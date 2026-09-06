import { ConflictException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { AvailabilityBlockType as PrismaAvailabilityBlockType, BookingStatus as PrismaBookingStatus, EmailDeliveryStatus as PrismaEmailDeliveryStatus, EquipmentStatus as PrismaEquipmentStatus, IdempotencyStatus as PrismaIdempotencyStatus, InquiryStatus as PrismaInquiryStatus, Prisma, PrismaClient, RentalStatus as PrismaRentalStatus } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { InMemoryStore, BookingRequestRecord, RentalRecord, AvailabilityBlockRecord, InquiryRecord, EmailDeliveryRecord, SessionRecord, AuditLogRecord, AdminIdentityRecord, IdempotencyRecord, SettingsRecord } from "../core/in-memory.store";
import { PRISMA_CLIENT } from "../core/prisma-client.token";
import { EquipmentImageRecord, EquipmentRecord } from "../equipment/equipment.types";
import { EquipmentService } from "../equipment/equipment.service";

export { PRISMA_CLIENT } from "../core/prisma-client.token";
const EMAIL_WORKER_LOCK_KEY = 2_048_230_905;

type EmailOutboxRow = {
  id: string;
  template_key: string;
  recipient: string;
  related_entity_type: string;
  related_entity_id: string;
  idempotency_key: string;
  payload: Prisma.JsonValue | null;
  provider_message_id: string | null;
  status: string;
  attempt_count: number;
  last_error: string | null;
  next_attempt_at: Date | null;
  locked_by: string | null;
  locked_until: Date | null;
  sent_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

@Injectable()
export class PersistenceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PersistenceService.name);
  private ready = false;
  private readonly persistedAuditIds = new Set<string>();
  private readonly workerId = `${process.env.WORKER_ID?.trim() || "worker"}-${process.pid}-${randomUUID()}`;
  private flushQueue: Promise<void> = Promise.resolve();
  private flushTimer?: NodeJS.Timeout;

  constructor(
    @Inject(PRISMA_CLIENT) private readonly prisma: PrismaClient | null,
    private readonly store: InMemoryStore,
    private readonly equipmentService: EquipmentService
  ) {}

  isEnabled(): boolean {
    return this.prisma !== null;
  }

  isReady(): boolean {
    return this.prisma === null || this.ready;
  }

  async onModuleInit(): Promise<void> {
    if (!this.prisma) return;
    try {
      await this.prisma.$connect();
      await this.ensureAdmin();
      await this.load();
      this.ready = true;
      await this.flush();
      this.flushTimer = setInterval(() => { void this.flushInBackground(); }, this.flushIntervalMs());
      this.flushTimer.unref();
    } catch (error) {
      this.ready = false;
      this.logger.error(`Database persistence is unavailable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.prisma) await this.prisma.$disconnect();
  }

  async flush(transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma || !this.ready) return;
    let release!: () => void;
    const previous = this.flushQueue;
    this.flushQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      await this.flushSnapshot(transaction);
    } finally {
      release();
    }
  }

  /**
   * Serializes a worker cycle across API/worker processes when PostgreSQL is enabled.
   * Memory mode executes immediately; Prisma mode uses a connection-scoped advisory
   * lock so only one scheduler can claim and deliver the in-memory queue at a time.
   */
  async withWorkerLease<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>): Promise<{ acquired: boolean; result?: T }> {
    if (!this.prisma) return { acquired: true, result: await task() };
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });

    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ locked: boolean }>>(Prisma.sql`SELECT pg_try_advisory_lock(${EMAIL_WORKER_LOCK_KEY}) AS locked`);
      if (!rows[0]?.locked) return { acquired: false };
      try {
        return { acquired: true, result: await task(tx) };
      } finally {
        await tx.$queryRaw(Prisma.sql`SELECT pg_advisory_unlock(${EMAIL_WORKER_LOCK_KEY})`);
      }
    });
  }

  /**
   * Runs a domain mutation and its outbox creation in one database transaction.
   * The existing interceptor remains as a compatibility flush for the snapshot
   * bridge, while new repository-owned writes can adopt this boundary incrementally.
   */
  async withDomainTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback?: () => void, isolationLevel?: Prisma.TransactionIsolationLevel, existingTransaction?: Prisma.TransactionClient): Promise<T> {
    if (!this.prisma) return task();
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const initialKeys = this.captureDomainKeys();
    try {
      if (existingTransaction) {
        const result = await task(existingTransaction);
        await this.flush(existingTransaction);
        return result;
      }
      const callback = async (transaction: Prisma.TransactionClient): Promise<T> => {
        const result = await task(transaction);
        await this.flush(transaction);
        return result;
      };
      return isolationLevel
        ? await this.prisma.$transaction(callback, { isolationLevel })
        : await this.prisma.$transaction(callback);
    } catch (error) {
      // Current repository adopters append records; remove only records created
      // by the failed operation so a later snapshot cannot resurrect rolled-back data.
      rollback?.();
      this.rollbackNewDomainRecords(initialKeys);
      throw error;
    }
  }

  /**
   * Repository primitive for dedicated writers. The idempotency key is unique in
   * PostgreSQL, so duplicate requests converge on the existing delivery record.
   * Booking/inquiry writers and booking decision paths pass their active
   * `withDomainTransaction` client here so row creation commits with the
   * triggering domain mutation.
   */
  async enqueueEmail(delivery: EmailDeliveryRecord, transaction?: Prisma.TransactionClient): Promise<EmailDeliveryRecord> {
    if (!this.prisma) return delivery;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const writer = transaction ?? this.prisma;
    const persisted = await writer.emailDelivery.upsert({
      where: { idempotencyKey: delivery.idempotencyKey },
      create: this.emailCreate(delivery),
      update: {}
    });
    return this.toEmail(persisted);
  }

  /**
   * Claims queued or abandoned deliveries with FOR UPDATE SKIP LOCKED. The caller
   * may pass the worker-cycle transaction so claim, provider delivery, and final
   * state persistence share one transaction under the advisory worker lease.
   */
  async claimEmailDeliveries(limit = 20, transaction?: Prisma.TransactionClient): Promise<EmailDeliveryRecord[]> {
    if (!this.prisma) return [];
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const safeLimit = Number.isFinite(limit) ? Math.min(100, Math.max(1, Math.floor(limit))) : 20;
    const leaseSeconds = this.emailClaimLeaseSeconds();
    const write = async (tx: Prisma.TransactionClient): Promise<EmailDeliveryRecord[]> => {
      const rows = await tx.$queryRaw<EmailOutboxRow[]>(Prisma.sql`
        WITH candidates AS (
          SELECT id
          FROM "email_deliveries"
          WHERE (
            "status" = 'QUEUED'::"EmailDeliveryStatus"
            OR ("status" = 'PROCESSING'::"EmailDeliveryStatus" AND "locked_until" IS NOT NULL AND "locked_until" <= CURRENT_TIMESTAMP)
          )
          AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= CURRENT_TIMESTAMP)
          ORDER BY "created_at" ASC
          LIMIT ${safeLimit}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE "email_deliveries" AS delivery
        SET "status" = 'PROCESSING'::"EmailDeliveryStatus",
            "locked_by" = ${this.workerId},
            "locked_until" = CURRENT_TIMESTAMP + (${leaseSeconds} * INTERVAL '1 second'),
            "attempt_count" = delivery."attempt_count" + 1,
            "updated_at" = CURRENT_TIMESTAMP
        FROM candidates
        WHERE delivery.id = candidates.id
        RETURNING delivery.*
      `);
      return rows.map((row) => this.toEmailRow(row));
    };
    if (transaction) return write(transaction);
    return this.prisma.$transaction(write);
  }

  /**
   * Finalizes a claimed delivery only while its lease is still owned by this worker.
   * A lost lease is surfaced instead of allowing a stale worker to overwrite state.
   */
  async finalizeEmailDelivery(delivery: EmailDeliveryRecord, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      const updated = await tx.emailDelivery.updateMany({
        where: { id: delivery.id, status: PrismaEmailDeliveryStatus.PROCESSING, lockedBy: this.workerId },
        data: this.emailUpdate(delivery)
      });
      if (updated.count !== 1) throw new ConflictException({ code: "EMAIL_CLAIM_LOST", message: "The email delivery lease is no longer owned by this worker." });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Requeues a failed delivery for an explicit admin retry. */
  async requeueEmailDelivery(id: string, transaction?: Prisma.TransactionClient): Promise<EmailDeliveryRecord> {
    if (!this.prisma) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const writer = transaction ?? this.prisma;
    const updated = await writer.emailDelivery.updateMany({
      where: { id, status: PrismaEmailDeliveryStatus.FAILED },
      data: { status: PrismaEmailDeliveryStatus.QUEUED, lastError: null, nextAttemptAt: null, lockedBy: null, lockedUntil: null, updatedAt: new Date() }
    });
    if (updated.count !== 1) {
      const current = await writer.emailDelivery.findUnique({ where: { id } });
      if (!current) throw new NotFoundException({ code: "EMAIL_NOT_FOUND", message: "Email delivery was not found." });
      return this.toEmail(current);
    }
    const current = await writer.emailDelivery.findUnique({ where: { id } });
    if (!current) throw new NotFoundException({ code: "EMAIL_NOT_FOUND", message: "Email delivery was not found." });
    return this.toEmail(current);
  }

  /**
   * Claims a pending request and its inventory allocation in one database transaction.
   * The exclusion constraint on rental_allocations is the cross-process conflict guard;
   * the in-memory transition queue remains useful for the memory-only development mode.
   */
  async reserveApproval(booking: BookingRequestRecord, rental: RentalRecord, actorId: string, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const decisionAt = new Date();
    const allocations = booking.items.map((item) => this.rentalAllocationCreate(rental, item.equipmentId));
    try {
      const reserve = async (tx: Prisma.TransactionClient): Promise<void> => {
        const claimed = await tx.bookingRequest.updateMany({
          where: { id: booking.id, status: PrismaBookingStatus.PENDING },
          data: { status: PrismaBookingStatus.APPROVED, decidedById: actorId, decidedAt: decisionAt, version: { increment: 1 } }
        });
        if (claimed.count !== 1) throw new ConflictException({ code: "BOOKING_INVALID_STATE", message: "Only pending requests can be approved." });
        await tx.rental.create({ data: this.rentalCreate(rental) });
        if (allocations.length) await tx.rentalAllocation.createMany({ data: allocations });
      };
      if (transaction) await reserve(transaction);
      else await this.prisma.$transaction(reserve, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      if (this.isExclusionViolation(error)) {
        throw new ConflictException({ code: "AVAILABILITY_CONFLICT", message: "One or more items are no longer available for these dates." });
      }
      if (this.isSerializationFailure(error)) {
        throw new ConflictException({ code: "AVAILABILITY_CONFLICT", message: "One or more items are no longer available for these dates." });
      }
      throw error;
    }
  }

  /**
   * Persists one booking aggregate through the caller's transaction. This is the
   * repository seam used by idempotent writes; the snapshot flush remains as a
   * compatibility path for unrelated legacy mutations.
   */
  async persistBooking(booking: BookingRequestRecord, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      await tx.bookingRequest.upsert({ where: { id: booking.id }, create: this.bookingCreate(booking), update: this.bookingUpdate(booking) });
      await tx.bookingItem.deleteMany({ where: { bookingRequestId: booking.id } });
      if (booking.items.length) await tx.bookingItem.createMany({ data: booking.items.map((item) => this.bookingItemCreate(booking.id, item)) });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Persists a rental and keeps its active allocation flags in sync. */
  async persistRental(rental: RentalRecord, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      await tx.rental.upsert({ where: { id: rental.id }, create: this.rentalCreate(rental), update: this.rentalUpdate(rental) });
      const booking = this.store.bookings.get(rental.bookingRequestId);
      if (!booking) return;
      for (const item of booking.items) {
        const allocation = this.rentalAllocationCreate(rental, item.equipmentId);
        await tx.rentalAllocation.upsert({ where: { id: allocation.id }, create: allocation, update: { rentalId: allocation.rentalId, equipmentId: allocation.equipmentId, startDate: allocation.startDate, endDate: allocation.endDate, active: allocation.active } });
      }
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Persists one inquiry aggregate through the caller's transaction. */
  async persistInquiry(inquiry: InquiryRecord, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      await tx.inquiry.upsert({ where: { id: inquiry.id }, create: this.inquiryCreate(inquiry), update: this.inquiryUpdate(inquiry) });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /**
   * Persists an equipment aggregate and its image set with optimistic
   * concurrency. The image replacement is scoped to the equipment row that
   * passed the version check, so a stale API instance cannot overwrite a newer
   * catalog edit.
   */
  async persistEquipment(item: EquipmentRecord, images: EquipmentImageRecord[], expectedVersion?: number, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      const existing = await tx.equipment.findUnique({ where: { id: item.id }, select: { version: true } });
      if (!existing) {
        try {
          await tx.equipment.create({ data: this.equipmentCreate(item) });
        } catch (error) {
          if (this.isUniqueViolation(error)) throw new ConflictException({ code: "EQUIPMENT_UNIQUE_CONFLICT", message: "Another equipment item already uses this slug or inventory code." });
          throw error;
        }
      } else {
        const version = expectedVersion ?? Math.max(0, item.version - 1);
        const updated = await tx.equipment.updateMany({ where: { id: item.id, version }, data: this.equipmentUpdate(item) });
        if (updated.count !== 1) throw new ConflictException({ code: "VERSION_CONFLICT", message: "This equipment item changed; refresh before saving." });
      }
      await tx.equipmentImage.deleteMany({ where: { equipmentId: item.id } });
      if (images.length) await tx.equipmentImage.createMany({ data: images.map((image) => this.imageCreate(item.id, image)) });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Persists a manual availability block with an optimistic version guard. */
  async persistAvailabilityBlock(block: AvailabilityBlockRecord, expectedVersion?: number, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      const existing = await tx.availabilityBlock.findUnique({ where: { id: block.id }, select: { version: true } });
      if (!existing) {
        try {
          await tx.availabilityBlock.create({ data: this.blockCreate(block) });
        } catch (error) {
          if (this.isAvailabilityBlockExclusionViolation(error)) {
            throw new ConflictException({ code: "AVAILABILITY_BLOCK_CONFLICT", message: "The block overlaps another availability block." });
          }
          throw error;
        }
        return;
      }
      const version = expectedVersion ?? Math.max(0, block.version - 1);
      let updated;
      try {
        updated = await tx.availabilityBlock.updateMany({ where: { id: block.id, version }, data: this.blockUpdate(block) });
      } catch (error) {
        if (this.isAvailabilityBlockExclusionViolation(error)) {
          throw new ConflictException({ code: "AVAILABILITY_BLOCK_CONFLICT", message: "The block overlaps another availability block." });
        }
        throw error;
      }
      if (updated.count !== 1) throw new ConflictException({ code: "VERSION_CONFLICT", message: "This availability block changed; refresh before saving." });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Deletes a manual availability block only if the caller still owns its version. */
  async deleteAvailabilityBlock(id: string, expectedVersion?: number, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      const where = expectedVersion === undefined ? { id } : { id, version: expectedVersion };
      const deleted = await tx.availabilityBlock.deleteMany({ where });
      if (deleted.count === 1) return;
      const current = await tx.availabilityBlock.findUnique({ where: { id }, select: { id: true } });
      if (!current) throw new NotFoundException({ code: "AVAILABILITY_BLOCK_NOT_FOUND", message: "Availability block was not found." });
      throw new ConflictException({ code: "VERSION_CONFLICT", message: "This availability block changed; refresh before saving." });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /**
   * Persists all business settings under one transaction-scoped advisory lock.
   * The `version` setting is the aggregate compare-and-swap token because the
   * schema intentionally stores settings as a compact key/value table.
   */
  async persistSettings(settings: SettingsRecord, expectedVersion?: number, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext('camera_rental_settings'))`);
      const versionRow = await tx.appSetting.findUnique({ where: { key: "version" } });
      const storedVersion = versionRow ? this.numberValue(versionRow.value, 1) : 1;
      if (expectedVersion !== undefined && storedVersion !== expectedVersion) {
        throw new ConflictException({ code: "VERSION_CONFLICT", message: "Settings changed; refresh before saving." });
      }
      for (const [key, value] of Object.entries(settings)) {
        if (value === undefined) continue;
        await tx.appSetting.upsert({
          where: { key },
          create: { key, value: this.json(value), version: settings.version },
          update: { value: this.json(value), version: settings.version }
        });
      }
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Persists a managed admin identity and optionally revokes its sessions. */
  async persistAdminIdentity(identity: AdminIdentityRecord, revokeSessions = false, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      try {
        await tx.user.upsert({
          where: { id: identity.userId },
          create: { id: identity.userId, email: identity.email, passwordHash: identity.passwordHash, role: "ADMIN", status: identity.status },
          update: { email: identity.email, passwordHash: identity.passwordHash, status: identity.status }
        });
      } catch (error) {
        if (this.isUniqueViolation(error)) throw new ConflictException({ code: "ADMIN_EMAIL_EXISTS", message: "An admin user with this email already exists." });
        throw error;
      }
      if (revokeSessions) await tx.adminSession.deleteMany({ where: { userId: identity.userId } });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
  }

  /** Stores a session using the opaque token (only its SHA-256 hash is persisted). */
  async persistSession(token: string, session: SessionRecord, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const writer = transaction ?? this.prisma;
    await writer.adminSession.upsert({ where: { id: session.id }, create: this.sessionCreate(this.hashToken(token), session), update: this.sessionUpdate(this.hashToken(token), session) });
  }

  /** Revokes a session by opaque token; the token itself never reaches SQL. */
  async revokeSession(token: string, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const writer = transaction ?? this.prisma;
    await writer.adminSession.deleteMany({ where: { tokenHash: this.hashToken(token) } });
  }

  /** Revokes every session for a managed admin identity. */
  async revokeAdminSessions(userId: string, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const writer = transaction ?? this.prisma;
    await writer.adminSession.deleteMany({ where: { userId } });
  }

  /**
   * Allocates a human-readable reference number under a transaction-scoped
   * advisory lock so separate API instances cannot issue the same code.
   */
  async nextReference(prefix: "CR" | "INQ", transaction?: Prisma.TransactionClient): Promise<string> {
    if (!this.prisma) return this.store.reference(prefix);
    if (!this.ready) throw new ServiceUnavailableException({ code: "PERSISTENCE_UNAVAILABLE", message: "The configured database is not ready." });
    const allocate = async (tx: Prisma.TransactionClient): Promise<string> => {
      const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${prefix}))`);
      const pattern = `${prefix}-${date}-%`;
      const rows = prefix === "CR"
        ? await tx.$queryRaw<Array<{ next: number }>>(Prisma.sql`SELECT COALESCE(MAX(CAST(split_part("reference_code", '-', 3) AS INTEGER)), 0) + 1 AS next FROM "booking_requests" WHERE "reference_code" LIKE ${pattern}`)
        : await tx.$queryRaw<Array<{ next: number }>>(Prisma.sql`SELECT COALESCE(MAX(CAST(split_part("reference_code", '-', 3) AS INTEGER)), 0) + 1 AS next FROM "inquiries" WHERE "reference_code" LIKE ${pattern}`);
      const next = Number(rows[0]?.next ?? 1);
      return `${prefix}-${date}-${String(next).padStart(4, "0")}`;
    };
    if (transaction) return allocate(transaction);
    return this.prisma.$transaction(allocate);
  }

  private async flushInBackground(): Promise<void> {
    try {
      await this.flush();
    } catch (error) {
      this.ready = false;
      this.logger.error(`Background persistence flush failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private captureDomainKeys() {
    return {
      bookingIds: new Set(this.store.bookings.keys()),
      inquiryIds: new Set(this.store.inquiries.keys()),
      emailIds: new Set(this.store.emailDeliveries.keys()),
      auditIds: new Set(this.store.auditLogs.map((audit) => audit.id))
    };
  }

  private rollbackNewDomainRecords(initial: ReturnType<PersistenceService["captureDomainKeys"]>): void {
    for (const id of this.store.bookings.keys()) if (!initial.bookingIds.has(id)) this.store.bookings.delete(id);
    for (const id of this.store.inquiries.keys()) if (!initial.inquiryIds.has(id)) this.store.inquiries.delete(id);
    for (const id of this.store.emailDeliveries.keys()) if (!initial.emailIds.has(id)) this.store.emailDeliveries.delete(id);
    for (let index = this.store.auditLogs.length - 1; index >= 0; index -= 1) {
      if (!initial.auditIds.has(this.store.auditLogs[index]?.id ?? "")) this.store.auditLogs.splice(index, 1);
    }
  }

  private flushIntervalMs(): number {
    const configured = Number(process.env.PERSISTENCE_FLUSH_INTERVAL_MS ?? 5_000);
    return Number.isFinite(configured) && configured >= 500 ? Math.floor(configured) : 5_000;
  }

  private emailClaimLeaseSeconds(): number {
    const configured = Number(process.env.EMAIL_CLAIM_LEASE_SECONDS ?? 120);
    return Number.isFinite(configured) && configured >= 5 ? Math.min(3_600, Math.floor(configured)) : 120;
  }

  private async ensureAdmin(): Promise<void> {
    if (!this.prisma) return;
    const email = (process.env.ADMIN_EMAIL ?? "admin@example.com").trim().toLowerCase();
    const passwordHash = process.env.ADMIN_PASSWORD_HASH ?? createHash("sha256").update(process.env.ADMIN_PASSWORD ?? "change-me-in-dev").digest("hex");
    const existing = await this.prisma.user.findMany({ where: { role: "ADMIN" }, orderBy: { createdAt: "asc" } });
    const users = existing.length ? existing : [await this.prisma.user.create({ data: { id: "admin_local", email, passwordHash, role: "ADMIN", status: "ACTIVE" } })];
    this.store.adminUsers.clear();
    for (const user of users) {
      const identity: AdminIdentityRecord = { userId: user.id, email: user.email, passwordHash: user.passwordHash, status: user.status };
      this.store.adminUsers.set(identity.userId, identity);
    }
    this.store.adminIdentity = this.store.adminUsers.get("admin_local") ?? this.store.adminUsers.get(users[0].id);
  }

  private async load(): Promise<void> {
    if (!this.prisma) return;
    const [equipment, blocks, bookings, rentals, inquiries, emails, audits, sessions, settings, idempotency] = await Promise.all([
      this.prisma.equipment.findMany({ include: { images: true } }),
      this.prisma.availabilityBlock.findMany(),
      this.prisma.bookingRequest.findMany({ include: { items: true } }),
      this.prisma.rental.findMany(),
      this.prisma.inquiry.findMany(),
      this.prisma.emailDelivery.findMany(),
      this.prisma.auditLog.findMany({ orderBy: { createdAt: "asc" } }),
      this.prisma.adminSession.findMany({ include: { user: true } }),
      this.prisma.appSetting.findMany(),
      this.prisma.idempotencyKey.findMany({ where: { status: PrismaIdempotencyStatus.COMPLETED } })
    ]);

    if (equipment.length) {
      this.equipmentService.restoreFromPersistence(
        equipment.map((item) => this.toEquipment(item)),
        equipment.map((item) => ({ equipmentId: item.id, images: item.images.map((image) => this.toImage(image)) }))
      );
    }
    this.store.availabilityBlocks.clear();
    blocks.forEach((block) => this.store.availabilityBlocks.set(block.id, this.toBlock(block)));
    this.store.bookings.clear();
    bookings.forEach((booking) => this.store.bookings.set(booking.id, this.toBooking(booking)));
    this.store.rentals.clear();
    rentals.forEach((rental) => this.store.rentals.set(rental.id, this.toRental(rental)));
    this.store.inquiries.clear();
    inquiries.forEach((inquiry) => this.store.inquiries.set(inquiry.id, this.toInquiry(inquiry)));
    this.store.emailDeliveries.clear();
    emails.forEach((email) => this.store.emailDeliveries.set(email.id, this.toEmail(email)));
    this.store.idempotency.clear();
    idempotency.forEach((item) => {
      if (typeof item.statusCode !== "number") return;
      const record: IdempotencyRecord = { requestHash: item.requestHash, statusCode: item.statusCode, response: item.response, createdAt: item.createdAt.toISOString() };
      this.store.idempotency.set(`${item.scope}:${item.key}`, record);
    });
    this.store.auditLogs.splice(0, this.store.auditLogs.length, ...audits.map((audit) => this.toAudit(audit)));
    this.persistedAuditIds.clear();
    audits.forEach((audit) => this.persistedAuditIds.add(audit.id));
    this.store.sessions.clear();
    sessions.forEach((session) => this.store.sessions.set(session.tokenHash, this.toSession(session)));
    const values = new Map(settings.map((setting) => [setting.key, setting.value]));
    this.store.settings = {
      ...this.store.settings,
      businessTimezone: this.stringValue(values.get("businessTimezone"), this.store.settings.businessTimezone),
      currency: "PHP",
      minRentalDays: this.numberValue(values.get("minRentalDays"), this.store.settings.minRentalDays),
      maxAdvanceDays: this.numberValue(values.get("maxAdvanceDays"), this.store.settings.maxAdvanceDays),
      bookingLeadDays: this.numberValue(values.get("bookingLeadDays"), this.store.settings.bookingLeadDays),
      contactEmail: this.stringValue(values.get("contactEmail"), this.store.settings.contactEmail),
      senderName: this.stringValue(values.get("senderName"), this.store.settings.senderName),
      termsVersion: this.stringValue(values.get("termsVersion"), this.store.settings.termsVersion),
      termsUrl: this.stringValue(values.get("termsUrl"), this.store.settings.termsUrl),
      privacyUrl: this.stringValue(values.get("privacyUrl"), this.store.settings.privacyUrl),
      version: this.numberValue(values.get("version"), this.store.settings.version)
    };
  }

  private async flushSnapshot(transaction?: Prisma.TransactionClient): Promise<void> {
    if (!this.prisma) return;
    const newAudits = this.store.auditLogs.filter((audit) => !this.persistedAuditIds.has(audit.id));
    const write = async (tx: Prisma.TransactionClient): Promise<void> => {
      // Aggregate writes are owned by explicit repositories. The interceptor
      // only retains append-only compatibility for queued email rows and audit
      // records; it never writes catalog, blocks, settings, identities, or
      // sessions from a potentially stale in-memory snapshot.
      if (this.store.emailDeliveries.size) {
        // Outbox rows are append-only from the snapshot path. Worker claims and
        // retries update rows with lease-aware methods, so a stale API snapshot
        // cannot reset a PROCESSING/SENT delivery or delete another process's job.
        await tx.emailDelivery.createMany({ data: [...this.store.emailDeliveries.values()].map((email) => this.emailCreate(email)), skipDuplicates: true });
      }

      for (const audit of newAudits) await tx.auditLog.create({ data: this.auditCreate(audit) });
    };
    if (transaction) await write(transaction);
    else await this.prisma.$transaction(write);
    newAudits.forEach((audit) => this.persistedAuditIds.add(audit.id));
  }

  private toEquipment(item: Prisma.EquipmentGetPayload<{ include: { images: true } }>): EquipmentRecord {
    return { id: item.id, slug: item.slug, name: item.name, brand: item.brand, model: item.model, category: item.category as EquipmentRecord["category"], description: item.description, dailyRateMinor: item.dailyRateMinor, depositMinor: item.depositMinor, currency: "PHP", inventoryCode: item.inventoryCode, serialNumber: item.serialNumber ?? undefined, condition: item.condition, status: item.status as EquipmentRecord["status"], imageUrl: `/equipment/${item.slug}.jpg`, specifications: this.recordValue(item.specifications), includedItems: this.stringArray(item.includedItems), isFeatured: item.isFeatured, publishedAt: item.publishedAt?.toISOString(), version: item.version, createdAt: item.createdAt.toISOString(), updatedAt: item.updatedAt.toISOString() };
  }

  private toImage(image: Prisma.EquipmentImageGetPayload<{}>): EquipmentImageRecord { return { id: image.id, storageKey: image.storageKey, altText: image.altText, sortOrder: image.sortOrder, isCover: image.isCover, url: `/media/${encodeURIComponent(image.storageKey)}` }; }
  private toBlock(block: Prisma.AvailabilityBlockGetPayload<{}>): AvailabilityBlockRecord { return { id: block.id, equipmentId: block.equipmentId, startDate: this.date(block.startDate), endDate: this.date(block.endDate), type: block.type as AvailabilityBlockRecord["type"], reason: block.reason, createdBy: block.createdById, createdAt: block.createdAt.toISOString(), updatedAt: block.updatedAt.toISOString(), version: block.version }; }
  private toBooking(booking: Prisma.BookingRequestGetPayload<{ include: { items: true } }>): BookingRequestRecord { return { id: booking.id, referenceCode: booking.referenceCode, statusTokenHash: booking.statusTokenHash, equipmentIds: booking.items.map((item) => item.equipmentId), items: booking.items.map((item) => ({ id: item.id, equipmentId: item.equipmentId, equipmentName: item.equipmentName, inventoryCode: item.inventoryCode, dailyRateMinor: item.dailyRateMinor, chargeableDays: item.chargeableDays, lineTotalMinor: item.lineTotalMinor })), customerName: booking.customerName, email: booking.email, mobile: booking.mobile, company: booking.company ?? undefined, intendedUse: booking.intendedUse, customerNote: booking.customerNote ?? undefined, preferredPickupTime: booking.preferredPickupTime ?? undefined, startDate: this.date(booking.startDate), endDate: this.date(booking.endDate), status: booking.status as BookingRequestRecord["status"], subtotalMinor: booking.subtotalMinor, adjustmentMinor: booking.adjustmentMinor, totalMinor: booking.totalMinor, currency: "PHP", pricingSnapshot: booking.pricingSnapshot, termsVersion: booking.termsVersion, termsAcceptedAt: booking.termsAcceptedAt.toISOString(), privacyAcceptedAt: booking.privacyAcceptedAt.toISOString(), adminNote: booking.adminNote ?? undefined, decisionReason: booking.decisionReason ?? undefined, decidedBy: booking.decidedById ?? undefined, decidedAt: booking.decidedAt?.toISOString(), expiresAt: booking.expiresAt.toISOString(), createdAt: booking.createdAt.toISOString(), updatedAt: booking.updatedAt.toISOString(), version: booking.version }; }
  private toRental(rental: Prisma.RentalGetPayload<{}>): RentalRecord { return { id: rental.id, bookingRequestId: rental.bookingRequestId, status: rental.status as RentalRecord["status"], plannedStart: this.date(rental.plannedStart), plannedEnd: this.date(rental.plannedEnd), pickedUpAt: rental.pickedUpAt?.toISOString(), returnedAt: rental.returnedAt?.toISOString(), pickupNote: rental.pickupNote ?? undefined, returnNote: rental.returnNote ?? undefined, conditionOut: this.recordOptional(rental.conditionOut), conditionIn: this.recordOptional(rental.conditionIn), approvedBy: rental.approvedById ?? undefined, createdAt: rental.createdAt.toISOString(), updatedAt: rental.updatedAt.toISOString(), version: rental.version }; }
  private toInquiry(inquiry: Prisma.InquiryGetPayload<{}>): InquiryRecord { return { id: inquiry.id, referenceCode: inquiry.referenceCode, name: inquiry.name, email: inquiry.email, mobile: inquiry.mobile ?? undefined, subject: inquiry.subject, message: inquiry.message, status: inquiry.status as InquiryRecord["status"], assignedTo: inquiry.assignedToId ?? undefined, resolvedAt: inquiry.resolvedAt?.toISOString(), createdAt: inquiry.createdAt.toISOString(), updatedAt: inquiry.updatedAt.toISOString(), version: inquiry.version }; }
  private toEmail(email: Prisma.EmailDeliveryGetPayload<{}>): EmailDeliveryRecord { return { id: email.id, templateKey: email.templateKey, recipient: email.recipient, entityType: email.relatedEntityType, entityId: email.relatedEntityId, idempotencyKey: email.idempotencyKey, status: email.status as EmailDeliveryRecord["status"], attemptCount: email.attemptCount, providerMessageId: email.providerMessageId ?? undefined, lastError: email.lastError ?? undefined, payload: this.emailPayload(email.payload), nextAttemptAt: email.nextAttemptAt?.toISOString(), lockedBy: email.lockedBy ?? undefined, lockedUntil: email.lockedUntil?.toISOString(), createdAt: email.createdAt.toISOString(), updatedAt: email.updatedAt.toISOString(), sentAt: email.sentAt?.toISOString() }; }
  private toEmailRow(email: EmailOutboxRow): EmailDeliveryRecord { return { id: email.id, templateKey: email.template_key, recipient: email.recipient, entityType: email.related_entity_type, entityId: email.related_entity_id, idempotencyKey: email.idempotency_key, status: email.status as EmailDeliveryRecord["status"], attemptCount: email.attempt_count, providerMessageId: email.provider_message_id ?? undefined, lastError: email.last_error ?? undefined, payload: this.emailPayload(email.payload), nextAttemptAt: email.next_attempt_at?.toISOString(), lockedBy: email.locked_by ?? undefined, lockedUntil: email.locked_until?.toISOString(), createdAt: email.created_at.toISOString(), updatedAt: email.updated_at.toISOString(), sentAt: email.sent_at?.toISOString() }; }
  private toAudit(audit: Prisma.AuditLogGetPayload<{}>): AuditLogRecord { return { id: audit.id, actorId: audit.actorId ?? undefined, action: audit.action, entityType: audit.entityType, entityId: audit.entityId, before: audit.before ?? undefined, after: audit.after ?? undefined, requestId: audit.requestId ?? undefined, createdAt: audit.createdAt.toISOString() }; }
  private toSession(session: Prisma.AdminSessionGetPayload<{ include: { user: true } }>): SessionRecord { return { id: session.id, userId: session.userId, email: session.user.email, role: session.user.role, csrfTokenHash: session.csrfTokenHash, createdAt: session.createdAt.toISOString(), expiresAt: session.expiresAt.toISOString() }; }

  private equipmentCreate(item: EquipmentRecord) { return { id: item.id, slug: item.slug, name: item.name, brand: item.brand, model: item.model, category: item.category, description: item.description, specifications: this.json(item.specifications), includedItems: this.json(item.includedItems), dailyRateMinor: item.dailyRateMinor, depositMinor: item.depositMinor, currency: item.currency, inventoryCode: item.inventoryCode, serialNumber: item.serialNumber, condition: item.condition, status: item.status as PrismaEquipmentStatus, isFeatured: item.isFeatured, publishedAt: this.dateTime(item.publishedAt), createdAt: this.dateTime(item.createdAt) ?? new Date(), updatedAt: this.dateTime(item.updatedAt) ?? new Date(), version: item.version }; }
  private equipmentUpdate(item: EquipmentRecord) { return { slug: item.slug, name: item.name, brand: item.brand, model: item.model, category: item.category, description: item.description, specifications: this.json(item.specifications), includedItems: this.json(item.includedItems), dailyRateMinor: item.dailyRateMinor, depositMinor: item.depositMinor, currency: item.currency, inventoryCode: item.inventoryCode, serialNumber: item.serialNumber, condition: item.condition, status: item.status as PrismaEquipmentStatus, isFeatured: item.isFeatured, publishedAt: this.dateTime(item.publishedAt), updatedAt: this.dateTime(item.updatedAt) ?? new Date(), version: item.version }; }
  private imageCreate(equipmentId: string, image: EquipmentImageRecord) { return { id: image.id, equipmentId, storageKey: image.storageKey, altText: image.altText, sortOrder: image.sortOrder, isCover: image.isCover }; }
  private blockCreate(block: AvailabilityBlockRecord) { return { id: block.id, equipmentId: block.equipmentId, startDate: this.dateOnly(block.startDate), endDate: this.dateOnly(block.endDate), type: block.type as PrismaAvailabilityBlockType, reason: block.reason, createdById: block.createdBy, createdAt: this.dateTime(block.createdAt) ?? new Date(), updatedAt: this.dateTime(block.updatedAt) ?? new Date(), version: block.version }; }
  private blockUpdate(block: AvailabilityBlockRecord) { return { equipmentId: block.equipmentId, startDate: this.dateOnly(block.startDate), endDate: this.dateOnly(block.endDate), type: block.type as PrismaAvailabilityBlockType, reason: block.reason, updatedAt: this.dateTime(block.updatedAt) ?? new Date(), version: block.version }; }
  private bookingCreate(booking: BookingRequestRecord) { return { id: booking.id, referenceCode: booking.referenceCode, statusTokenHash: booking.statusTokenHash, customerName: booking.customerName, email: booking.email, mobile: booking.mobile, company: booking.company, intendedUse: booking.intendedUse, customerNote: booking.customerNote, preferredPickupTime: booking.preferredPickupTime, startDate: this.dateOnly(booking.startDate), endDate: this.dateOnly(booking.endDate), status: booking.status as PrismaBookingStatus, subtotalMinor: booking.subtotalMinor, adjustmentMinor: booking.adjustmentMinor, totalMinor: booking.totalMinor, currency: booking.currency, pricingSnapshot: this.json(booking.pricingSnapshot), termsVersion: booking.termsVersion, termsAcceptedAt: this.dateTime(booking.termsAcceptedAt) ?? new Date(), privacyAcceptedAt: this.dateTime(booking.privacyAcceptedAt) ?? new Date(), adminNote: booking.adminNote, decisionReason: booking.decisionReason, decidedById: booking.decidedBy, decidedAt: this.dateTime(booking.decidedAt), expiresAt: this.dateTime(booking.expiresAt) ?? new Date(), createdAt: this.dateTime(booking.createdAt) ?? new Date(), updatedAt: this.dateTime(booking.updatedAt) ?? new Date(), version: booking.version }; }
  private bookingUpdate(booking: BookingRequestRecord) { const data = this.bookingCreate(booking); const { id: _id, referenceCode: _referenceCode, statusTokenHash: _statusTokenHash, createdAt: _createdAt, ...update } = data; return update; }
  private bookingItemCreate(bookingRequestId: string, item: BookingRequestRecord["items"][number]) { return { id: item.id, bookingRequestId, equipmentId: item.equipmentId, equipmentName: item.equipmentName, inventoryCode: item.inventoryCode, dailyRateMinor: item.dailyRateMinor, chargeableDays: item.chargeableDays, lineTotalMinor: item.lineTotalMinor }; }
  private rentalCreate(rental: RentalRecord) { return { id: rental.id, bookingRequestId: rental.bookingRequestId, status: rental.status as PrismaRentalStatus, plannedStart: this.dateOnly(rental.plannedStart), plannedEnd: this.dateOnly(rental.plannedEnd), pickedUpAt: this.dateTime(rental.pickedUpAt), returnedAt: this.dateTime(rental.returnedAt), pickupNote: rental.pickupNote, returnNote: rental.returnNote, conditionOut: rental.conditionOut ? this.json(rental.conditionOut) : undefined, conditionIn: rental.conditionIn ? this.json(rental.conditionIn) : undefined, approvedById: rental.approvedBy, createdAt: this.dateTime(rental.createdAt) ?? new Date(), updatedAt: this.dateTime(rental.updatedAt) ?? new Date(), version: rental.version }; }
  private rentalUpdate(rental: RentalRecord) { const data = this.rentalCreate(rental); const { id: _id, bookingRequestId: _bookingRequestId, createdAt: _createdAt, ...update } = data; return update; }
  private rentalAllocationCreate(rental: RentalRecord, equipmentId: string) { return { id: `${rental.id}:${equipmentId}`, rentalId: rental.id, equipmentId, startDate: this.dateOnly(rental.plannedStart), endDate: this.dateOnly(rental.plannedEnd), active: ["CONFIRMED", "PICKED_UP", "OVERDUE"].includes(rental.status) }; }
  private rentalAllocationsSnapshot() {
    const allocations: Array<ReturnType<PersistenceService["rentalAllocationCreate"]>> = [];
    for (const rental of this.store.rentals.values()) {
      const booking = this.store.bookings.get(rental.bookingRequestId);
      if (!booking) continue;
      for (const item of booking.items) allocations.push(this.rentalAllocationCreate(rental, item.equipmentId));
    }
    return allocations;
  }
  private inquiryCreate(inquiry: InquiryRecord) { return { id: inquiry.id, referenceCode: inquiry.referenceCode, name: inquiry.name, email: inquiry.email, mobile: inquiry.mobile, subject: inquiry.subject, message: inquiry.message, status: inquiry.status as PrismaInquiryStatus, assignedToId: inquiry.assignedTo, resolvedAt: this.dateTime(inquiry.resolvedAt), createdAt: this.dateTime(inquiry.createdAt) ?? new Date(), updatedAt: this.dateTime(inquiry.updatedAt) ?? new Date(), version: inquiry.version }; }
  private inquiryUpdate(inquiry: InquiryRecord) { const data = this.inquiryCreate(inquiry); const { id: _id, referenceCode: _referenceCode, createdAt: _createdAt, ...update } = data; return update; }
  private emailCreate(email: EmailDeliveryRecord) { return { id: email.id, templateKey: email.templateKey, recipient: email.recipient, relatedEntityType: email.entityType, relatedEntityId: email.entityId, idempotencyKey: email.idempotencyKey, payload: email.payload ? this.json(email.payload) : undefined, providerMessageId: email.providerMessageId, status: email.status as PrismaEmailDeliveryStatus, attemptCount: email.attemptCount, lastError: email.lastError, nextAttemptAt: this.dateTime(email.nextAttemptAt), lockedBy: email.lockedBy, lockedUntil: this.dateTime(email.lockedUntil), sentAt: this.dateTime(email.sentAt), createdAt: this.dateTime(email.createdAt) ?? new Date(), updatedAt: this.dateTime(email.updatedAt) ?? new Date() }; }
  private emailUpdate(email: EmailDeliveryRecord) { const data = this.emailCreate(email); const { id: _id, idempotencyKey: _idempotencyKey, createdAt: _createdAt, ...update } = data; return update; }
  private sessionCreate(tokenHash: string, session: SessionRecord) { return { id: session.id, userId: session.userId, tokenHash, csrfTokenHash: session.csrfTokenHash, expiresAt: this.dateTime(session.expiresAt) ?? new Date(), createdAt: this.dateTime(session.createdAt) ?? new Date() }; }
  private sessionUpdate(tokenHash: string, session: SessionRecord) { return { userId: session.userId, tokenHash, csrfTokenHash: session.csrfTokenHash, expiresAt: this.dateTime(session.expiresAt) ?? new Date() }; }
  private auditCreate(audit: AuditLogRecord) { return { id: audit.id, actorId: audit.actorId, action: audit.action, entityType: audit.entityType, entityId: audit.entityId, before: audit.before === undefined ? undefined : this.json(audit.before), after: audit.after === undefined ? undefined : this.json(audit.after), requestId: audit.requestId, createdAt: this.dateTime(audit.createdAt) ?? new Date() }; }

  private date(value: Date): string { return value.toISOString().slice(0, 10); }
  private dateOnly(value: string): Date { return new Date(`${value.slice(0, 10)}T00:00:00.000Z`); }
  private dateTime(value?: string): Date | undefined { return value ? new Date(value) : undefined; }
  private json(value: unknown): Prisma.InputJsonValue { return value as Prisma.InputJsonValue; }
  private recordValue(value: Prisma.JsonValue): Record<string, string> { return value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, String(item)])) : {}; }
  private recordOptional(value: Prisma.JsonValue | null): Record<string, unknown> | undefined { return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
  private emailPayload(value: Prisma.JsonValue | null): EmailDeliveryRecord["payload"] | undefined {
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const payload = value as Record<string, unknown>;
    if (typeof payload.subject !== "string" || typeof payload.text !== "string" || typeof payload.html !== "string") return undefined;
    return { subject: payload.subject, text: payload.text, html: payload.html };
  }
  private stringArray(value: Prisma.JsonValue): string[] { return Array.isArray(value) ? value.map(String) : []; }
  private stringValue(value: Prisma.JsonValue | undefined, fallback: string): string { return typeof value === "string" ? value : fallback; }
  private numberValue(value: Prisma.JsonValue | undefined, fallback: number): number { return typeof value === "number" && Number.isFinite(value) ? value : fallback; }
  private hashToken(value: string): string { return createHash("sha256").update(value).digest("hex"); }
  private isExclusionViolation(error: unknown): boolean { const message = error instanceof Error ? `${error.name} ${error.message}` : String(error); return message.includes("23P01") || message.includes("rental_allocations_no_active_overlap"); }
  private isAvailabilityBlockExclusionViolation(error: unknown): boolean { const message = error instanceof Error ? `${error.name} ${error.message}` : String(error); return message.includes("23P01") || message.includes("availability_blocks_no_overlap"); }
  private isUniqueViolation(error: unknown): boolean {
    return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "P2002");
  }
  private isSerializationFailure(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    const candidate = error as { code?: unknown; message?: unknown };
    return candidate.code === "P2034" || (typeof candidate.message === "string" && /serialize|serialization failure|write conflict|deadlock/i.test(candidate.message));
  }
}
