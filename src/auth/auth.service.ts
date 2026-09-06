import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional, UnauthorizedException } from "@nestjs/common";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { Request } from "express";
import { AuditService } from "../core/audit.service";
import { AdminIdentityRecord, InMemoryStore, SessionRecord } from "../core/in-memory.store";
import { CreateAdminUserDto, UpdateAdminUserDto } from "./auth.dto";

export const SESSION_COOKIE = "cr_session";
export const CSRF_HEADER = "x-csrf-token";

export type AuthenticatedRequest = Request & { admin?: SessionRecord };

export function hashAdminPassword(password: string): string {
  const n = 32_768;
  const r = 8;
  const p = 1;
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64, { N: n, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${n}$${r}$${p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

@Injectable()
export class AuthService {
  private readonly sessionLifetimeMs = 8 * 60 * 60 * 1000;

  constructor(private readonly store: InMemoryStore, @Optional() private readonly auditService?: AuditService) {}

  login(email: string, password: string) {
    const normalizedEmail = email.trim().toLowerCase();
    const identity = this.findByEmail(normalizedEmail);
    if (!identity) throw new UnauthorizedException({ code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." });
    if (identity.status === "SUSPENDED") throw new UnauthorizedException({ code: "ADMIN_SUSPENDED", message: "This admin account is suspended." });
    if (!this.verifyConfiguredPassword(password, identity.passwordHash)) {
      throw new UnauthorizedException({ code: "INVALID_CREDENTIALS", message: "Email or password is incorrect." });
    }
    return this.createSession(identity);
  }

  refresh(request: Request) {
    const session = this.authenticate(request);
    const revokedToken = this.revoke(request);
    const identity = this.findById(session.userId);
    if (!identity) throw new UnauthorizedException({ code: "AUTH_REQUIRED", message: "An admin identity is no longer available." });
    return { ...this.createSession(identity), revokedToken, revokedSession: session };
  }

  authenticate(request: Request): SessionRecord {
    const token = this.extractToken(request);
    if (!token) throw new UnauthorizedException({ code: "AUTH_REQUIRED", message: "An admin session is required." });
    const tokenHash = this.hash(token);
    const session = this.store.sessions.get(tokenHash);
    if (!session || new Date(session.expiresAt).getTime() <= Date.now()) {
      if (session) this.store.sessions.delete(tokenHash);
      throw new UnauthorizedException({ code: "AUTH_EXPIRED", message: "The admin session has expired." });
    }
    const identity = this.findById(session.userId);
    if (identity?.status === "SUSPENDED") {
      this.store.sessions.delete(tokenHash);
      throw new UnauthorizedException({ code: "ADMIN_SUSPENDED", message: "This admin account is suspended." });
    }
    return session;
  }

  assertCsrf(request: Request, session: SessionRecord): void {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") return;
    if (!this.readCookie(request, SESSION_COOKIE)) return;
    const supplied = request.header(CSRF_HEADER);
    if (!supplied || !this.secureEquals(this.hash(supplied), session.csrfTokenHash)) {
      throw new UnauthorizedException({ code: "CSRF_REQUIRED", message: "A valid CSRF token is required for this action." });
    }
  }

  revoke(request: Request): string | undefined {
    const token = this.extractToken(request);
    if (token) this.store.sessions.delete(this.hash(token));
    return token;
  }

  /** Returns the complete persisted identity for a managed-user repository write. */
  adminIdentityRecord(id: string): AdminIdentityRecord | undefined {
    this.ensureBootstrapIdentity();
    const identity = this.store.adminUsers.get(id);
    return identity ? { ...identity } : undefined;
  }

  /** Restores a managed identity after a failed repository transaction. */
  restoreAdminIdentity(id: string, identity?: AdminIdentityRecord): void {
    if (identity) {
      this.store.adminUsers.set(id, { ...identity });
      if (this.store.adminIdentity?.userId === id) this.store.adminIdentity = { ...identity };
    } else {
      this.store.adminUsers.delete(id);
      if (this.store.adminIdentity?.userId === id) this.store.adminIdentity = undefined;
    }
  }

  /** Captures all in-memory sessions so user updates can roll back cleanly. */
  snapshotSessions(): Array<[string, SessionRecord]> {
    return [...this.store.sessions.entries()].map(([tokenHash, session]) => [tokenHash, { ...session }]);
  }

  restoreSessions(snapshot: Array<[string, SessionRecord]>): void {
    this.store.sessions.clear();
    for (const [tokenHash, session] of snapshot) this.store.sessions.set(tokenHash, { ...session });
  }

  rememberSession(token: string, session: SessionRecord): void {
    this.store.sessions.set(this.hash(token), { ...session });
  }

  forgetSession(token: string): void {
    this.store.sessions.delete(this.hash(token));
  }

  user(session: SessionRecord) {
    return { id: session.userId, email: session.email, role: session.role };
  }

  listAdminUsers() {
    this.ensureBootstrapIdentity();
    return [...this.store.adminUsers.values()]
      .sort((left, right) => left.email.localeCompare(right.email))
      .map((identity) => this.publicAdminUser(identity));
  }

  createAdminUser(input: CreateAdminUserDto, actorId: string) {
    this.ensureBootstrapIdentity();
    const email = this.normalizeEmail(input.email);
    if ([...this.store.adminUsers.values()].some((identity) => identity.email === email)) {
      throw new ConflictException({ code: "ADMIN_EMAIL_EXISTS", message: "An admin user with this email already exists." });
    }
    this.assertPassword(input.password);
    const identity: AdminIdentityRecord = { userId: this.store.id("admin"), email, passwordHash: hashAdminPassword(input.password), status: "ACTIVE" };
    this.store.adminUsers.set(identity.userId, identity);
    this.recordAudit("admin_user.created", identity.userId, actorId, undefined, this.publicAdminUser(identity));
    return this.publicAdminUser(identity);
  }

  updateAdminUser(id: string, input: UpdateAdminUserDto, actorId: string) {
    this.ensureBootstrapIdentity();
    const existing = this.store.adminUsers.get(id);
    if (!existing) throw new NotFoundException({ code: "ADMIN_USER_NOT_FOUND", message: "The admin user was not found." });
    if (input.email === undefined && input.status === undefined && input.password === undefined) {
      throw new BadRequestException({ code: "ADMIN_USER_UPDATE_EMPTY", message: "Provide an email, status, or password change." });
    }
    const email = input.email === undefined ? existing.email : this.normalizeEmail(input.email);
    if ([...this.store.adminUsers.values()].some((identity) => identity.userId !== id && identity.email === email)) {
      throw new ConflictException({ code: "ADMIN_EMAIL_EXISTS", message: "An admin user with this email already exists." });
    }
    if (input.password !== undefined) this.assertPassword(input.password);
    if (existing.status === "ACTIVE" && input.status === "SUSPENDED" && [...this.store.adminUsers.values()].filter((identity) => identity.status === "ACTIVE").length <= 1) {
      throw new ConflictException({ code: "ADMIN_LAST_ACTIVE", message: "At least one active admin user must remain." });
    }
    const next: AdminIdentityRecord = {
      ...existing,
      email,
      status: input.status ?? existing.status,
      passwordHash: input.password === undefined ? existing.passwordHash : hashAdminPassword(input.password)
    };
    this.store.adminUsers.set(id, next);
    if (this.store.adminIdentity?.userId === id) this.store.adminIdentity = next;
    if (input.password !== undefined || next.status === "SUSPENDED") this.revokeUserSessions(id);
    this.recordAudit("admin_user.updated", id, actorId, this.publicAdminUser(existing), this.publicAdminUser(next));
    return this.publicAdminUser(next);
  }

  private ensureBootstrapIdentity(): void {
    if (this.store.adminUsers.size > 0) return;
    const identity = this.store.adminIdentity ?? {
      userId: "admin_local",
      email: (process.env.ADMIN_EMAIL ?? "admin@example.com").trim().toLowerCase(),
      passwordHash: (process.env.ADMIN_PASSWORD_HASH ?? createHash("sha256").update(process.env.ADMIN_PASSWORD ?? "change-me-in-dev").digest("hex")).trim(),
      status: "ACTIVE" as const
    };
    this.store.adminIdentity = identity;
    this.store.adminUsers.set(identity.userId, identity);
  }

  private findByEmail(email: string): AdminIdentityRecord | undefined {
    this.ensureBootstrapIdentity();
    return [...this.store.adminUsers.values()].find((identity) => identity.email === email);
  }

  private findById(id: string): AdminIdentityRecord | undefined {
    this.ensureBootstrapIdentity();
    return this.store.adminUsers.get(id);
  }

  private normalizeEmail(email: string): string {
    return email.trim().toLowerCase();
  }

  private assertPassword(password: string): void {
    if (password.length < 12 || password.length > 200) {
      throw new BadRequestException({ code: "ADMIN_PASSWORD_INVALID", message: "Admin passwords must be between 12 and 200 characters." });
    }
  }

  private publicAdminUser(identity: AdminIdentityRecord) {
    return { id: identity.userId, email: identity.email, status: identity.status };
  }

  private recordAudit(action: string, entityId: string, actorId: string, before: unknown, after: unknown): void {
    this.auditService?.record({ action, entityType: "admin_user", entityId, actorId, before, after });
  }

  private revokeUserSessions(userId: string): void {
    for (const [tokenHash, session] of this.store.sessions.entries()) {
      if (session.userId === userId) this.store.sessions.delete(tokenHash);
    }
  }

  private createSession(identity: AdminIdentityRecord) {
    const token = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(24).toString("base64url");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + this.sessionLifetimeMs).toISOString();
    const session: SessionRecord = {
      id: this.store.id("session"),
      userId: identity.userId,
      email: identity.email,
      role: "ADMIN",
      csrfTokenHash: this.hash(csrfToken),
      createdAt: now.toISOString(),
      expiresAt
    };
    this.store.sessions.set(this.hash(token), session);
    return { token, csrfToken, session };
  }

  private extractToken(request: Request): string | undefined {
    const bearer = request.header("authorization");
    if (bearer?.startsWith("Bearer ")) return bearer.slice(7).trim();
    return this.readCookie(request, SESSION_COOKIE);
  }

  private readCookie(request: Request, name: string): string | undefined {
    const cookieHeader = request.headers.cookie;
    if (!cookieHeader) return undefined;
    const entry = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    return entry ? decodeURIComponent(entry.slice(name.length + 1)) : undefined;
  }

  private hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }

  private verifyConfiguredPassword(password: string, encoded: string): boolean {
    if (!encoded.startsWith("scrypt$")) return this.secureEquals(this.hash(password), encoded);
    const parts = encoded.split("$");
    if (parts.length !== 6) return false;
    const [, nValue, rValue, pValue, saltValue, expectedValue] = parts;
    const n = Number(nValue);
    const r = Number(rValue);
    const p = Number(pValue);
    if (!Number.isInteger(n) || n < 16_384 || n > 1_048_576 || !Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 8) return false;
    try {
      const salt = Buffer.from(saltValue, "base64url");
      const expected = Buffer.from(expectedValue, "base64url");
      const derived = scryptSync(password, salt, expected.length || 64, { N: n, r, p, maxmem: Math.max(64 * 1024 * 1024, 128 * n * r + 1024) });
      return expected.length > 0 && this.secureEqualsBuffer(derived, expected);
    } catch {
      return false;
    }
  }

  private secureEqualsBuffer(left: Buffer, right: Buffer): boolean {
    return left.length === right.length && timingSafeEqual(left, right);
  }

  private secureEquals(left: string, right: string): boolean {
    const leftBuffer = Buffer.from(left);
    const rightBuffer = Buffer.from(right);
    return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
  }
}
