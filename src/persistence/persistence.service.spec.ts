import { PrismaClient } from "@prisma/client";
import { AuditService } from "../core/audit.service";
import { InMemoryStore, BookingRequestRecord, EmailDeliveryRecord, InquiryRecord, RentalRecord } from "../core/in-memory.store";
import { EquipmentService } from "../equipment/equipment.service";
import { PersistenceService } from "./persistence.service";

function records() {
  const booking = {
    id: "booking_1",
    items: [{ equipmentId: "equipment_1" }]
  } as BookingRequestRecord;
  const rental = {
    id: "rental_1",
    bookingRequestId: booking.id,
    status: "CONFIRMED",
    plannedStart: "2026-09-10",
    plannedEnd: "2026-09-12",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
    version: 1
  } as RentalRecord;
  return { booking, rental };
}

function emailRecord(): EmailDeliveryRecord {
  return {
    id: "email_1",
    templateKey: "booking_requested",
    recipient: "customer@example.com",
    entityType: "booking_request",
    entityId: "booking_1",
    idempotencyKey: "booking:booking_1:requested",
    status: "QUEUED",
    attemptCount: 0,
    payload: { subject: "Request received", text: "Request received", html: "<p>Request received</p>" },
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z"
  };
}

function completeBooking(): BookingRequestRecord {
  return {
    id: "booking_1",
    referenceCode: "CR-20260905-0001",
    statusTokenHash: "status_hash",
    equipmentIds: ["equipment_1"],
    items: [{ id: "booking_item_1", equipmentId: "equipment_1", equipmentName: "Camera", inventoryCode: "CAM-1", dailyRateMinor: 10000, chargeableDays: 2, lineTotalMinor: 20000 }],
    customerName: "Customer",
    email: "customer@example.com",
    mobile: "09170000000",
    intendedUse: "Shoot",
    startDate: "2026-09-10",
    endDate: "2026-09-11",
    status: "PENDING",
    subtotalMinor: 20000,
    adjustmentMinor: 0,
    totalMinor: 20000,
    currency: "PHP",
    pricingSnapshot: { subtotalMinor: 20000 },
    termsVersion: "2026-09-05",
    termsAcceptedAt: "2026-09-05T00:00:00.000Z",
    privacyAcceptedAt: "2026-09-05T00:00:00.000Z",
    expiresAt: "2026-09-12T00:00:00.000Z",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
    version: 1
  };
}

function completeInquiry(): InquiryRecord {
  return {
    id: "inquiry_1",
    referenceCode: "INQ-20260905-0001",
    name: "Customer",
    email: "customer@example.com",
    subject: "Question",
    message: "Is this available?",
    status: "NEW",
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
    version: 1
  };
}

describe("PersistenceService reservation boundary", () => {
  it("claims the pending request and creates allocation rows serializably", async () => {
    const tx = {
      bookingRequest: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      rental: { create: jest.fn().mockResolvedValue({}) },
      rentalAllocation: { createMany: jest.fn().mockResolvedValue({ count: 1 }) }
    };
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<void>) => callback(tx)) } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;
    const { booking, rental } = records();

    await service.reserveApproval(booking, rental, "admin_local");

    expect(tx.bookingRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: booking.id, status: "PENDING" } }));
    expect(tx.rental.create).toHaveBeenCalledTimes(1);
    expect(tx.rentalAllocation.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ rentalId: rental.id, equipmentId: "equipment_1", active: true })] });
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { isolationLevel: "Serializable" });
  });

  it("maps the PostgreSQL exclusion violation to a stable availability conflict", async () => {
    const prisma = { $transaction: jest.fn().mockRejectedValue(new Error("23P01 rental_allocations_no_active_overlap")) } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await expect(service.reserveApproval(records().booking, records().rental, "admin_local")).rejects.toMatchObject({ response: { code: "AVAILABILITY_CONFLICT" } });
  });

  it("maps a serializable write conflict to a stable availability conflict", async () => {
    const serializationFailure = Object.assign(new Error("Transaction failed due to a write conflict"), { code: "P2034" });
    const prisma = { $transaction: jest.fn().mockRejectedValue(serializationFailure) } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await expect(service.reserveApproval(records().booking, records().rental, "admin_local")).rejects.toMatchObject({ response: { code: "AVAILABILITY_CONFLICT" } });
  });

  it("runs one worker cycle at a time when the database lease is held", async () => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce([{ locked: true }])
      .mockResolvedValueOnce([]);
    const tx = { $queryRaw: queryRaw };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx))
    } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    const result = await service.withWorkerLease(async () => "sent");

    expect(result).toEqual({ acquired: true, result: "sent" });
    expect(queryRaw).toHaveBeenCalledTimes(2);
  });

  it("skips a worker cycle when another process owns the lease", async () => {
    const queryRaw = jest.fn().mockResolvedValueOnce([{ locked: false }]);
    const tx = { $queryRaw: queryRaw };
    const prisma = {
      $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx))
    } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;
    const task = jest.fn().mockResolvedValue("not-sent");

    const result = await service.withWorkerLease(task);

    expect(result).toEqual({ acquired: false });
    expect(task).not.toHaveBeenCalled();
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("persists outbox rows by their idempotency key", async () => {
    const persisted = {
      ...emailRecord(),
      createdAt: new Date(emailRecord().createdAt),
      updatedAt: new Date(emailRecord().updatedAt),
      payload: emailRecord().payload
    };
    const upsert = jest.fn().mockResolvedValue(persisted);
    const prisma = { emailDelivery: { upsert } } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    const result = await service.enqueueEmail(emailRecord());

    expect(result.id).toBe("email_1");
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { idempotencyKey: emailRecord().idempotencyKey } }));
  });

  it("uses the caller transaction for outbox creation", async () => {
    const persisted = {
      ...emailRecord(),
      createdAt: new Date(emailRecord().createdAt),
      updatedAt: new Date(emailRecord().updatedAt),
      payload: emailRecord().payload
    };
    const transactionUpsert = jest.fn().mockResolvedValue(persisted);
    const prismaUpsert = jest.fn();
    const transaction = { emailDelivery: { upsert: transactionUpsert } };
    const prisma = { emailDelivery: { upsert: prismaUpsert } } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await service.enqueueEmail(emailRecord(), transaction as never);

    expect(transactionUpsert).toHaveBeenCalledTimes(1);
    expect(prismaUpsert).not.toHaveBeenCalled();
  });

  it("allocates booking references under a transaction-scoped advisory lock", async () => {
    const queryRaw = jest.fn()
      .mockResolvedValueOnce([{ next: 8 }]);
    const executeRaw = jest.fn().mockResolvedValue(1);
    const transaction = { $executeRaw: executeRaw, $queryRaw: queryRaw };
    const prisma = {} as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await expect(service.nextReference("CR", transaction as never)).resolves.toMatch(/^CR-\d{8}-0008$/);
    expect(executeRaw).toHaveBeenCalledTimes(1);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  it("claims queued rows with a database-native skip-locked query", async () => {
    const rawRow = {
      id: "email_1",
      template_key: "booking_requested",
      recipient: "customer@example.com",
      related_entity_type: "booking_request",
      related_entity_id: "booking_1",
      idempotency_key: "booking:booking_1:requested",
      payload: emailRecord().payload,
      provider_message_id: null,
      status: "PROCESSING",
      attempt_count: 1,
      last_error: null,
      next_attempt_at: null,
      locked_by: "worker",
      locked_until: new Date("2026-09-05T00:02:00.000Z"),
      sent_at: null,
      created_at: new Date("2026-09-05T00:00:00.000Z"),
      updated_at: new Date("2026-09-05T00:00:00.000Z")
    };
    const tx = { $queryRaw: jest.fn().mockResolvedValue([rawRow]) };
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    const claimed = await service.claimEmailDeliveries(10);

    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: "email_1", status: "PROCESSING", attemptCount: 1, lockedBy: "worker" });
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("rolls back newly appended domain records when the transaction flush fails", async () => {
    const tx = {};
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) } as unknown as PrismaClient;
    const store = new InMemoryStore();
    const service = new PersistenceService(prisma, store, new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;
    jest.spyOn(service, "flush").mockRejectedValue(new Error("database write failed"));

    await expect(service.withDomainTransaction(async () => {
      store.bookings.set("booking_new", records().booking);
      return "ok";
    })).rejects.toThrow("database write failed");

    expect(store.bookings.has("booking_new")).toBe(false);
  });

  it("removes an outbox row when its domain transaction rolls back", async () => {
    const tx = {};
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) } as unknown as PrismaClient;
    const store = new InMemoryStore();
    const service = new PersistenceService(prisma, store, new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;
    jest.spyOn(service, "flush").mockRejectedValue(new Error("database write failed"));

    await expect(service.withDomainTransaction(async () => {
      store.emailDeliveries.set("email_new", emailRecord());
      return "ok";
    })).rejects.toThrow("database write failed");

    expect(store.emailDeliveries.has("email_new")).toBe(false);
  });

  it("passes the active transaction through a domain boundary", async () => {
    const tx = {};
    const prisma = { $transaction: jest.fn(async (callback: (value: typeof tx) => Promise<unknown>) => callback(tx)) } as unknown as PrismaClient;
    const service = new PersistenceService(prisma, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;
    const flush = jest.spyOn(service, "flush").mockResolvedValue(undefined);

    const result = await service.withDomainTransaction(async (transaction) => transaction === tx ? "committed" : "wrong");

    expect(result).toBe("committed");
    expect(flush).toHaveBeenCalledWith(tx);
  });

  it("persists booking, rental, and inquiry aggregates through a caller transaction", async () => {
    const booking = completeBooking();
    const rental = { ...records().rental, bookingRequestId: booking.id };
    const inquiry = completeInquiry();
    const store = new InMemoryStore();
    store.bookings.set(booking.id, booking);
    const tx = {
      bookingRequest: { upsert: jest.fn().mockResolvedValue({}), },
      bookingItem: { deleteMany: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({}) },
      rental: { upsert: jest.fn().mockResolvedValue({}) },
      rentalAllocation: { upsert: jest.fn().mockResolvedValue({}) },
      inquiry: { upsert: jest.fn().mockResolvedValue({}) }
    };
    const service = new PersistenceService({} as PrismaClient, store, new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await service.persistBooking(booking, tx as never);
    await service.persistRental(rental, tx as never);
    await service.persistInquiry(inquiry, tx as never);

    expect(tx.bookingRequest.upsert).toHaveBeenCalledTimes(1);
    expect(tx.bookingItem.createMany).toHaveBeenCalledWith({ data: [expect.objectContaining({ bookingRequestId: booking.id })] });
    expect(tx.rental.upsert).toHaveBeenCalledTimes(1);
    expect(tx.rentalAllocation.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { id: `${rental.id}:equipment_1` } }));
    expect(tx.inquiry.upsert).toHaveBeenCalledTimes(1);
  });

  it("does not flush stale booking, rental, or inquiry snapshots", async () => {
    const store = new InMemoryStore();
    const { booking, rental } = records();
    store.bookings.set(booking.id, booking);
    store.rentals.set(rental.id, rental);
    store.inquiries.set("inquiry_stale", completeInquiry());
    const tx = {
      user: { upsert: jest.fn().mockResolvedValue({}) },
      equipment: { upsert: jest.fn().mockResolvedValue({}) },
      equipmentImage: { deleteMany: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({}) },
      availabilityBlock: { upsert: jest.fn().mockResolvedValue({}) },
      emailDelivery: { createMany: jest.fn().mockResolvedValue({}) },
      adminSession: { upsert: jest.fn().mockResolvedValue({}) },
      appSetting: { upsert: jest.fn().mockResolvedValue({}) },
      auditLog: { create: jest.fn().mockResolvedValue({}) }
    };
    const service = new PersistenceService({} as PrismaClient, store, new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await (service as unknown as { flushSnapshot: (transaction: unknown) => Promise<void> }).flushSnapshot(tx);

    expect(tx.user.upsert).not.toHaveBeenCalled();
    expect(tx.equipment.upsert).not.toHaveBeenCalled();
    expect(tx.availabilityBlock.upsert).not.toHaveBeenCalled();
    expect(tx.adminSession.upsert).not.toHaveBeenCalled();
    expect(tx.appSetting.upsert).not.toHaveBeenCalled();
  });

  it("persists equipment through a version-guarded transaction and replaces only its images", async () => {
    const equipment = new EquipmentService().findById("equipment_sony_a7iv");
    const tx = {
      equipment: { findUnique: jest.fn().mockResolvedValue({ version: equipment.version }), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      equipmentImage: { deleteMany: jest.fn().mockResolvedValue({}), createMany: jest.fn().mockResolvedValue({}) }
    };
    const service = new PersistenceService({} as PrismaClient, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await service.persistEquipment(equipment, [], equipment.version, tx as never);

    expect(tx.equipment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: equipment.id, version: equipment.version } }));
    expect(tx.equipmentImage.deleteMany).toHaveBeenCalledWith({ where: { equipmentId: equipment.id } });
    expect(tx.equipmentImage.createMany).not.toHaveBeenCalled();
  });

  it("persists and deletes availability blocks with optimistic version guards", async () => {
    const block = {
      id: "block_1", equipmentId: "equipment_sony_a7iv", startDate: "2026-09-10", endDate: "2026-09-12",
      type: "MAINTENANCE", reason: "Cleaning", createdBy: "admin_local", createdAt: "2026-09-05T00:00:00.000Z", updatedAt: "2026-09-05T00:00:00.000Z", version: 1
    } as const;
    const tx = {
      availabilityBlock: {
        findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: block.id }),
        create: jest.fn().mockResolvedValue({}),
        deleteMany: jest.fn().mockResolvedValue({ count: 1 })
      }
    };
    const service = new PersistenceService({} as PrismaClient, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await service.persistAvailabilityBlock(block, undefined, tx as never);
    await service.deleteAvailabilityBlock(block.id, block.version, tx as never);

    expect(tx.availabilityBlock.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ id: block.id }) }));
    expect(tx.availabilityBlock.deleteMany).toHaveBeenCalledWith({ where: { id: block.id, version: block.version } });
  });

  it("maps a database availability-block exclusion violation to a stable conflict", async () => {
    const block = {
      id: "block_2", equipmentId: "equipment_sony_a7iv", startDate: "2026-09-10", endDate: "2026-09-12",
      type: "MAINTENANCE", reason: "Cleaning", createdBy: "admin_local", createdAt: "2026-09-05T00:00:00.000Z", updatedAt: "2026-09-05T00:00:00.000Z", version: 1
    } as const;
    const tx = {
      availabilityBlock: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(new Error("23P01 availability_blocks_no_overlap"))
      }
    };
    const service = new PersistenceService({} as PrismaClient, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await expect(service.persistAvailabilityBlock(block, undefined, tx as never)).rejects.toMatchObject({ response: { code: "AVAILABILITY_BLOCK_CONFLICT" } });
  });

  it("serializes settings writes under an advisory lock and compares the aggregate version", async () => {
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      appSetting: { findUnique: jest.fn().mockResolvedValue({ value: 1 }), upsert: jest.fn().mockResolvedValue({}) }
    };
    const service = new PersistenceService({} as PrismaClient, new InMemoryStore(), new EquipmentService());
    (service as unknown as { ready: boolean }).ready = true;

    await service.persistSettings(new InMemoryStore().settings, 1, tx as never);

    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.appSetting.upsert).toHaveBeenCalled();
  });
});
