import { AuthService } from "./auth.service";
import { InMemoryStore } from "../core/in-memory.store";
import { createHash, randomBytes, scryptSync } from "node:crypto";

describe("AuthService", () => {
  const originalEmail = process.env.ADMIN_EMAIL;
  const originalPassword = process.env.ADMIN_PASSWORD;
  const originalPasswordHash = process.env.ADMIN_PASSWORD_HASH;

  afterEach(() => {
    if (originalEmail === undefined) delete process.env.ADMIN_EMAIL; else process.env.ADMIN_EMAIL = originalEmail;
    if (originalPassword === undefined) delete process.env.ADMIN_PASSWORD; else process.env.ADMIN_PASSWORD = originalPassword;
    if (originalPasswordHash === undefined) delete process.env.ADMIN_PASSWORD_HASH; else process.env.ADMIN_PASSWORD_HASH = originalPasswordHash;
  });

  it("creates and authenticates a rotating cookie session", () => {
    process.env.ADMIN_EMAIL = "owner@example.com";
    process.env.ADMIN_PASSWORD = "secret-password";
    const auth = new AuthService(new InMemoryStore());
    const result = auth.login("owner@example.com", "secret-password");
    const request = { method: "GET", headers: { authorization: `Bearer ${result.token}` }, header(name: string) { return name.toLowerCase() === "authorization" ? `Bearer ${result.token}` : undefined; } } as never;
    expect(auth.authenticate(request).email).toBe("owner@example.com");
    expect(result.csrfToken).toHaveLength(32);
  });

  it("accepts a SHA-256 password hash without requiring plaintext credentials", () => {
    process.env.ADMIN_EMAIL = "owner@example.com";
    delete process.env.ADMIN_PASSWORD;
    process.env.ADMIN_PASSWORD_HASH = createHash("sha256").update("secret-password").digest("hex");
    const auth = new AuthService(new InMemoryStore());
    expect(auth.login("owner@example.com", "secret-password").session.email).toBe("owner@example.com");
  });

  it("verifies the production scrypt password format", () => {
    process.env.ADMIN_EMAIL = "owner@example.com";
    delete process.env.ADMIN_PASSWORD;
    const salt = randomBytes(16);
    const hash = scryptSync("secret-password", salt, 64, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    process.env.ADMIN_PASSWORD_HASH = `scrypt$16384$8$1$${salt.toString("base64url")}$${hash.toString("base64url")}`;
    const auth = new AuthService(new InMemoryStore());
    expect(auth.login("owner@example.com", "secret-password").session.email).toBe("owner@example.com");
    expect(() => auth.login("owner@example.com", "wrong-password")).toThrow("Email or password is incorrect.");
  });

  it("prefers a persisted admin identity over bootstrap environment values", () => {
    const store = new InMemoryStore();
    store.adminIdentity = {
      userId: "admin_local",
      email: "db-owner@example.com",
      passwordHash: createHash("sha256").update("db-password").digest("hex"),
      status: "ACTIVE"
    };
    process.env.ADMIN_EMAIL = "env-owner@example.com";
    process.env.ADMIN_PASSWORD = "env-password";
    const auth = new AuthService(store);
    expect(auth.login("db-owner@example.com", "db-password").session.email).toBe("db-owner@example.com");
  });

  it("supports managed admin creation, password rotation, and suspension", () => {
    const store = new InMemoryStore();
    const auth = new AuthService(store);
    const created = auth.createAdminUser({ email: "Operator@Example.com", password: "first-password-123" }, "admin_local");
    expect(created).toEqual({ id: expect.any(String), email: "operator@example.com", status: "ACTIVE" });
    expect(auth.login("operator@example.com", "first-password-123").session.userId).toBe(created.id);

    auth.updateAdminUser(created.id, { password: "rotated-password-456" }, "admin_local");
    expect(() => auth.login("operator@example.com", "first-password-123")).toThrow("Email or password is incorrect.");
    expect(auth.login("operator@example.com", "rotated-password-456").session.userId).toBe(created.id);

    auth.updateAdminUser(created.id, { status: "SUSPENDED" }, "admin_local");
    expect(auth.listAdminUsers()).toContainEqual({ id: created.id, email: "operator@example.com", status: "SUSPENDED" });
    expect(() => auth.login("operator@example.com", "rotated-password-456")).toThrow("This admin account is suspended.");
  });

  it("does not suspend the final active admin user", () => {
    const store = new InMemoryStore();
    const auth = new AuthService(store);
    expect(() => auth.updateAdminUser("admin_local", { status: "SUSPENDED" }, "admin_local")).toThrow("At least one active admin user must remain.");
  });
});
