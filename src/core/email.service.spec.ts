import { EmailProvider, EmailService } from "./email.service";
import { InMemoryStore } from "./in-memory.store";

const message = {
  templateKey: "booking_requested",
  to: "customer@example.com",
  entityType: "booking_request",
  entityId: "booking_1",
  idempotencyKey: "booking:booking_1:requested",
  subject: "Request received",
  text: "Request received",
  html: "<p>Request received</p>"
};

describe("EmailService", () => {
  it("deduplicates queued deliveries by idempotency key", async () => {
    const sent: string[] = [];
    const provider: EmailProvider = { send: async (input) => { sent.push(input.idempotencyKey); return { providerMessageId: "provider_1" }; } };
    const service = new EmailService(new InMemoryStore(), provider);
    const first = await service.enqueue(message);
    const second = await service.enqueue(message);
    expect(second.id).toBe(first.id);
    expect(first.status).toBe("QUEUED");
    await service.processQueued();
    expect(sent).toEqual([message.idempotencyKey]);
    expect((await service.list())[0]?.status).toBe("SENT");
  });

  it("persists a new delivery through the active domain transaction", async () => {
    const store = new InMemoryStore();
    const transaction = {};
    const persisted = {
      id: "email_persisted",
      templateKey: message.templateKey,
      recipient: message.to,
      entityType: message.entityType,
      entityId: message.entityId,
      idempotencyKey: message.idempotencyKey,
      status: "QUEUED" as const,
      attemptCount: 0,
      payload: { subject: message.subject, text: message.text, html: message.html },
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const persistence = {
      isEnabled: () => true,
      enqueueEmail: jest.fn().mockResolvedValue(persisted)
    };
    const service = new EmailService(store, { send: async () => ({ providerMessageId: "unused" }) }, persistence as never);

    const result = await service.enqueue(message, transaction as never);

    expect(result).toEqual(persisted);
    expect(persistence.enqueueEmail).toHaveBeenCalledWith(expect.objectContaining({ idempotencyKey: message.idempotencyKey }), transaction);
    expect(store.emailDeliveries.get(persisted.id)).toEqual(persisted);
  });

  it("does not resend a delivery that already succeeded", async () => {
    const provider: EmailProvider = { send: async () => ({ providerMessageId: "provider_1" }) };
    const service = new EmailService(new InMemoryStore(), provider);
    const delivery = await service.enqueue(message);
    await service.processQueued();
    await expect(service.retry(delivery.id)).rejects.toMatchObject({ response: { code: "EMAIL_ALREADY_SENT" } });
  });

  it("caps provider failures and leaves a manual retry path", async () => {
    const originalMaxAttempts = process.env.EMAIL_MAX_ATTEMPTS;
    process.env.EMAIL_MAX_ATTEMPTS = "1";
    try {
      const provider: EmailProvider = { send: async () => { throw new Error("provider unavailable"); } };
      const service = new EmailService(new InMemoryStore(), provider);
      const delivery = await service.enqueue(message);
      await service.processQueued();
      expect((await service.list())[0]).toMatchObject({ id: delivery.id, status: "FAILED", attemptCount: 1, lastError: "provider unavailable" });
      expect((await service.retry(delivery.id)).status).toBe("QUEUED");
    } finally {
      if (originalMaxAttempts === undefined) delete process.env.EMAIL_MAX_ATTEMPTS; else process.env.EMAIL_MAX_ATTEMPTS = originalMaxAttempts;
    }
  });

  it("claims and finalizes deliveries through the durable outbox adapter", async () => {
    const store = new InMemoryStore();
    const sent: string[] = [];
    const provider: EmailProvider = { send: async (input) => { sent.push(input.idempotencyKey); return { providerMessageId: "provider_durable" }; } };
    const claimed = {
      id: "email_durable",
      templateKey: message.templateKey,
      recipient: message.to,
      entityType: message.entityType,
      entityId: message.entityId,
      idempotencyKey: message.idempotencyKey,
      status: "PROCESSING" as const,
      attemptCount: 1,
      payload: { subject: message.subject, text: message.text, html: message.html },
      lockedBy: "worker",
      lockedUntil: new Date(Date.now() + 60_000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const persistence = {
      isEnabled: () => true,
      claimEmailDeliveries: jest.fn().mockResolvedValue([claimed]),
      finalizeEmailDelivery: jest.fn().mockResolvedValue(undefined),
      enqueueEmail: jest.fn()
    };
    const service = new EmailService(store, provider, persistence as never);

    await expect(service.processQueued()).resolves.toBe(1);

    expect(sent).toEqual([message.idempotencyKey]);
    expect(persistence.claimEmailDeliveries).toHaveBeenCalledWith(20, undefined);
    expect(persistence.finalizeEmailDelivery).toHaveBeenCalledWith(expect.objectContaining({ id: claimed.id, status: "SENT", attemptCount: 1 }), undefined);
  });
});
