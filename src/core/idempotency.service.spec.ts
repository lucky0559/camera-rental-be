import { IdempotencyService } from "./idempotency.service";
import { InMemoryStore } from "./in-memory.store";
import { createHash } from "node:crypto";

type FakeRow = {
  scope: string;
  key: string;
  requestHash: string;
  status: "PROCESSING" | "COMPLETED";
  statusCode: number | null;
  response: unknown;
  lockedBy: string | null;
  lockedUntil: Date | null;
  createdAt: Date;
};

function fakePrisma(initial?: FakeRow) {
  let row = initial;
  const findUnique = jest.fn(async () => row);
  const updateMany = jest.fn(async (args: { data: Partial<FakeRow> }) => {
    if (!row) return { count: 0 };
    row = { ...row, ...args.data };
    return { count: 1 };
  });
  const transaction = {
    $executeRaw: jest.fn(async () => {
      if (row) return 0;
      row = {
        scope: "booking:create",
        key: "key-1",
        requestHash: createHash("sha256").update(JSON.stringify({ name: "A" })).digest("hex"),
        status: "PROCESSING",
        statusCode: null,
        response: null,
        lockedBy: null,
        lockedUntil: new Date(Date.now() + 60_000),
        createdAt: new Date()
      };
      return 1;
    }),
    idempotencyKey: { findUnique, updateMany }
  };
  return {
    row: () => row,
    tx: transaction,
    $transaction: jest.fn(async (callback: (tx: typeof transaction) => unknown) => callback(transaction)),
    idempotencyKey: { findUnique }
  } as any;
}

describe("IdempotencyService", () => {
  it("replays a memory-mode response and rejects payload reuse", async () => {
    const service = new IdempotencyService(new InMemoryStore());
    const operation = jest.fn(async () => ({ statusCode: 201, response: { id: "booking_1" } }));

    await expect(service.execute("booking:create", "key-1", { name: "A" }, operation)).resolves.toMatchObject({ replayed: false, statusCode: 201 });
    await expect(service.execute("booking:create", "key-1", { name: "A" }, operation)).resolves.toMatchObject({ replayed: true, response: { id: "booking_1" } });
    await expect(service.execute("booking:create", "key-1", { name: "B" }, operation)).rejects.toMatchObject({ response: { code: "IDEMPOTENCY_KEY_REUSED" } });
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("claims and completes a durable request in the same transaction", async () => {
    const store = new InMemoryStore();
    const prisma = fakePrisma();
    const service = new IdempotencyService(store, prisma);
    const operation = jest.fn(async (transaction?: unknown) => ({ statusCode: 201, response: { id: "booking_1", transactionSeen: Boolean(transaction) } }));

    const result = await service.execute("booking:create", "key-1", { name: "A" }, operation);

    expect(result).toEqual({ replayed: false, statusCode: 201, response: { id: "booking_1", transactionSeen: true } });
    expect(operation).toHaveBeenCalledTimes(1);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.row()).toMatchObject({ status: "COMPLETED", statusCode: 201, response: { id: "booking_1", transactionSeen: true } });
    await expect(service.execute("booking:create", "key-1", { name: "A" }, operation)).resolves.toMatchObject({ replayed: true });
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it("replays a completed durable row after an in-memory restart", async () => {
    const requestHash = createHash("sha256").update(JSON.stringify({ name: "A" })).digest("hex");
    const prisma = fakePrisma({
      scope: "booking:create",
      key: "key-1",
      requestHash,
      status: "COMPLETED",
      statusCode: 201,
      response: { id: "booking_persisted" },
      lockedBy: null,
      lockedUntil: null,
      createdAt: new Date()
    });
    const service = new IdempotencyService(new InMemoryStore(), prisma);
    const operation = jest.fn(async () => ({ statusCode: 201, response: { id: "should_not_run" } }));

    await expect(service.execute("booking:create", "key-1", { name: "A" }, operation)).resolves.toEqual({ replayed: true, statusCode: 201, response: { id: "booking_persisted" } });
    expect(operation).not.toHaveBeenCalled();
  });

  it("retries one serialization failure before surfacing the mutation result", async () => {
    const prisma = fakePrisma();
    prisma.$transaction.mockRejectedValueOnce(Object.assign(new Error("serialization failure"), { code: "P2034" }));
    const service = new IdempotencyService(new InMemoryStore(), prisma);

    await expect(service.execute("booking:create", "key-1", { name: "A" }, async () => ({ statusCode: 201, response: { id: "booking_1" } }))).resolves.toMatchObject({ replayed: false });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });
});
