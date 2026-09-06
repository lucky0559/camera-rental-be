import { ConflictException, Inject, Injectable, Optional } from "@nestjs/common";
import { IdempotencyStatus as PrismaIdempotencyStatus, Prisma, PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { InMemoryStore } from "./in-memory.store";
import { MetricsService } from "./metrics.service";
import { PRISMA_CLIENT } from "./prisma-client.token";

export interface IdempotentResult<T> {
  replayed: boolean;
  statusCode: number;
  response: T;
}

type IdempotentOperation<T> = (transaction?: Prisma.TransactionClient) => Promise<Omit<IdempotentResult<T>, "replayed">>;

type DurableOutcome<T> =
  | { kind: "complete"; result: Omit<IdempotentResult<T>, "replayed">; replayed: boolean }
  | { kind: "wait" };

type WaitOutcome<T> =
  | { kind: "complete"; result: Omit<IdempotentResult<T>, "replayed"> }
  | { kind: "retry" }
  | { kind: "timeout" };

@Injectable()
export class IdempotencyService {
  constructor(
    private readonly store: InMemoryStore,
    @Optional() @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient | null = null,
    @Optional() private readonly metrics?: MetricsService
  ) {}

  requireKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length > 120) {
      throw new ConflictException({ code: "IDEMPOTENCY_KEY_REQUIRED", message: "Provide a valid Idempotency-Key header." });
    }
    return key;
  }

  async execute<T>(scope: string, key: string, payload: unknown, operation: IdempotentOperation<T>): Promise<IdempotentResult<T>> {
    const storageKey = `${scope}:${key}`;
    const requestHash = createHash("sha256").update(JSON.stringify(payload) ?? "undefined").digest("hex");
    const existing = this.store.idempotency.get(storageKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        this.metrics?.increment("camera_rental_idempotency_conflicts_total", { reason: "request_hash" });
        throw new ConflictException({ code: "IDEMPOTENCY_KEY_REUSED", message: "The idempotency key was already used with a different request." });
      }
      this.metrics?.increment("camera_rental_idempotency_replays_total", { mode: this.prisma ? "database" : "memory" });
      return { replayed: true, statusCode: existing.statusCode, response: existing.response as T };
    }

    if (!this.prisma) return this.executeInMemory(storageKey, requestHash, operation);
    return this.executeDurably(storageKey, scope, key, requestHash, operation);
  }

  private async executeInMemory<T>(storageKey: string, requestHash: string, operation: IdempotentOperation<T>): Promise<IdempotentResult<T>> {
    const result = await operation();
    this.store.idempotency.set(storageKey, {
      requestHash,
      statusCode: result.statusCode,
      response: result.response,
      createdAt: this.store.now()
    });
    this.metrics?.increment("camera_rental_idempotency_completed_total", { mode: "memory" });
    return { ...result, replayed: false };
  }

  private async executeDurably<T>(storageKey: string, scope: string, key: string, requestHash: string, operation: IdempotentOperation<T>): Promise<IdempotentResult<T>> {
    const owner = `${process.pid}-${randomUUID()}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let outcome: DurableOutcome<T>;
      try {
        outcome = await this.prisma!.$transaction((transaction) => this.claimAndExecute(transaction, scope, key, requestHash, owner, operation), { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      } catch (error) {
        if (attempt === 0 && this.isSerializationFailure(error)) continue;
        throw error;
      }
      if (outcome.kind === "complete") {
        const result = { ...outcome.result, replayed: outcome.replayed };
        this.remember(storageKey, requestHash, outcome.result);
        this.metrics?.increment(outcome.replayed ? "camera_rental_idempotency_replays_total" : "camera_rental_idempotency_completed_total", { mode: "database" });
        return result;
      }

      const waited = await this.waitForCompletion<T>(scope, key, requestHash);
      if (waited.kind === "complete") {
        this.remember(storageKey, requestHash, waited.result);
        this.metrics?.increment("camera_rental_idempotency_replays_total", { mode: "database" });
        return { ...waited.result, replayed: true };
      }
      if (waited.kind === "timeout") {
        throw new ConflictException({ code: "IDEMPOTENCY_IN_PROGRESS", message: "A request with this idempotency key is still in progress. Retry shortly." });
      }
    }
    throw new ConflictException({ code: "IDEMPOTENCY_IN_PROGRESS", message: "A request with this idempotency key is still in progress. Retry shortly." });
  }

  private async claimAndExecute<T>(transaction: Prisma.TransactionClient, scope: string, key: string, requestHash: string, owner: string, operation: IdempotentOperation<T>): Promise<DurableOutcome<T>> {
    const leaseSeconds = this.leaseSeconds();
    const inserted = await transaction.$executeRaw(Prisma.sql`
      INSERT INTO "idempotency_keys" ("id", "scope", "key", "request_hash", "status", "locked_by", "locked_until", "created_at", "updated_at")
      VALUES (${randomUUID()}, ${scope}, ${key}, ${requestHash}, 'PROCESSING'::"IdempotencyStatus", ${owner}, CURRENT_TIMESTAMP + (${leaseSeconds} * INTERVAL '1 second'), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT ("scope", "key") DO NOTHING
    `);
    let row = await transaction.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
    if (!row) return { kind: "wait" };
    if (row.requestHash !== requestHash) this.throwKeyReuse();
    if (row.status === PrismaIdempotencyStatus.COMPLETED) {
      if (typeof row.statusCode !== "number") return { kind: "wait" };
      return { kind: "complete", replayed: true, result: { statusCode: row.statusCode, response: row.response } as Omit<IdempotentResult<T>, "replayed"> };
    }

    let claimed = Number(inserted) === 1;
    if (!claimed) {
      const now = new Date();
      const takeover = await transaction.idempotencyKey.updateMany({
        where: {
          scope,
          key,
          status: PrismaIdempotencyStatus.PROCESSING,
          OR: [{ lockedUntil: null }, { lockedUntil: { lte: now } }]
        },
        data: { lockedBy: owner, lockedUntil: new Date(Date.now() + leaseSeconds * 1000) }
      });
      claimed = takeover.count === 1;
      if (!claimed) {
        row = await transaction.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
        if (row?.requestHash !== requestHash) this.throwKeyReuse();
        if (row?.status === PrismaIdempotencyStatus.COMPLETED && typeof row.statusCode === "number") {
          return { kind: "complete", replayed: true, result: { statusCode: row.statusCode, response: row.response } as Omit<IdempotentResult<T>, "replayed"> };
        }
        return { kind: "wait" };
      }
    }

    const result = await operation(transaction);
    const completed = await transaction.idempotencyKey.updateMany({
      where: { scope, key, status: PrismaIdempotencyStatus.PROCESSING, lockedBy: owner },
      data: { status: PrismaIdempotencyStatus.COMPLETED, statusCode: result.statusCode, response: this.toJson(result.response), lockedBy: null, lockedUntil: null }
    });
    if (completed.count !== 1) throw new ConflictException({ code: "IDEMPOTENCY_CLAIM_LOST", message: "The idempotency claim expired before the request completed." });
    return { kind: "complete", replayed: false, result };
  }

  private async waitForCompletion<T>(scope: string, key: string, requestHash: string): Promise<WaitOutcome<T>> {
    const attempts = this.waitAttempts();
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const row = await this.prisma!.idempotencyKey.findUnique({ where: { scope_key: { scope, key } } });
      if (!row) return { kind: "retry" };
      if (row.requestHash !== requestHash) this.throwKeyReuse();
      if (row.status === PrismaIdempotencyStatus.COMPLETED && typeof row.statusCode === "number") {
        return { kind: "complete", result: { statusCode: row.statusCode, response: row.response } as Omit<IdempotentResult<T>, "replayed"> };
      }
      if (!row.lockedUntil || row.lockedUntil.getTime() <= Date.now()) return { kind: "retry" };
      await this.delay(this.waitIntervalMs());
    }
    return { kind: "timeout" };
  }

  private remember(storageKey: string, requestHash: string, result: Omit<IdempotentResult<unknown>, "replayed">): void {
    this.store.idempotency.set(storageKey, { requestHash, statusCode: result.statusCode, response: result.response, createdAt: this.store.now() });
  }

  private throwKeyReuse(): never {
    this.metrics?.increment("camera_rental_idempotency_conflicts_total", { reason: "request_hash" });
    throw new ConflictException({ code: "IDEMPOTENCY_KEY_REUSED", message: "The idempotency key was already used with a different request." });
  }

  private toJson(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
    if (value === undefined) return Prisma.JsonNull;
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private leaseSeconds(): number {
    const configured = Number(process.env.IDEMPOTENCY_LEASE_SECONDS ?? 60);
    return Number.isFinite(configured) && configured >= 5 ? Math.min(3_600, Math.floor(configured)) : 60;
  }

  private waitIntervalMs(): number {
    const configured = Number(process.env.IDEMPOTENCY_WAIT_INTERVAL_MS ?? 100);
    return Number.isFinite(configured) && configured >= 25 ? Math.min(1_000, Math.floor(configured)) : 100;
  }

  private waitAttempts(): number {
    const configured = Number(process.env.IDEMPOTENCY_WAIT_ATTEMPTS ?? 25);
    return Number.isFinite(configured) && configured >= 1 ? Math.min(100, Math.floor(configured)) : 25;
  }

  private delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  private isSerializationFailure(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { code?: unknown; message?: unknown };
    return candidate.code === "P2034" || (typeof candidate.message === "string" && /serialize|serialization failure/i.test(candidate.message));
  }
}
