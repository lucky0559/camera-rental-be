import { ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PersistenceService } from "../persistence/persistence.service";
import { InMemoryStore, EmailDeliveryRecord } from "./in-memory.store";
import { MetricsService } from "./metrics.service";

export interface EmailMessage {
  templateKey: string;
  to: string;
  entityType: string;
  entityId: string;
  idempotencyKey: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailProvider {
  send(message: EmailMessage): Promise<{ providerMessageId: string }>;
}

export const EMAIL_PROVIDER = "EMAIL_PROVIDER";

@Injectable()
export class LoggingEmailProvider implements EmailProvider {
  async send(message: EmailMessage): Promise<{ providerMessageId: string }> {
    const providerMessageId = `log_${Buffer.from(`${message.templateKey}:${message.to}:${message.entityId}`).toString("base64url").slice(0, 32)}`;
    return { providerMessageId };
  }
}

@Injectable()
export class ResendEmailProvider implements EmailProvider {
  async send(message: EmailMessage): Promise<{ providerMessageId: string }> {
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) throw new Error("RESEND_API_KEY is not configured.");
    const timeoutMs = Number(process.env.EMAIL_TIMEOUT_MS ?? 10_000);
    const replyTo = process.env.EMAIL_REPLY_TO?.trim();
    const body: Record<string, unknown> = {
      from: process.env.EMAIL_FROM ?? "Camera Rental <onboarding@resend.dev>",
      to: [message.to],
      subject: message.subject,
      text: message.text,
      html: message.html
    };
    if (replyTo) body.reply_to = replyTo;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10_000)
    });
    if (!response.ok) throw new Error(`Resend returned HTTP ${response.status}.`);
    const payload = await response.json() as { id?: string };
    if (!payload.id) throw new Error("Resend did not return a message ID.");
    return { providerMessageId: payload.id };
  }
}

@Injectable()
export class BrevoEmailProvider implements EmailProvider {
  async send(message: EmailMessage): Promise<{ providerMessageId: string }> {
    const apiKey = process.env.BREVO_API_KEY;
    if (!apiKey) throw new Error("BREVO_API_KEY is not configured.");
    const timeoutMs = Number(process.env.EMAIL_TIMEOUT_MS ?? 10_000);
    const sender = parseEmailAddress(process.env.EMAIL_FROM ?? "Camera Rental <onboarding@brevo.com>");
    const replyTo = process.env.EMAIL_REPLY_TO?.trim();
    const body: Record<string, unknown> = {
      sender,
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text,
      htmlContent: message.html
    };
    if (replyTo) body.replyTo = parseEmailAddress(replyTo);

    const response = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { accept: "application/json", "api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10_000)
    });
    if (!response.ok) throw new Error(`Brevo returned HTTP ${response.status}.`);
    const payload = await response.json() as { messageId?: unknown };
    if (typeof payload.messageId !== "string" || !payload.messageId) throw new Error("Brevo did not return a message ID.");
    return { providerMessageId: payload.messageId };
  }
}

function parseEmailAddress(value: string): { email: string; name?: string } {
  const trimmed = value.trim();
  const match = trimmed.match(/^(.+?)\s*<([^<>]+)>$/u);
  if (!match) return { email: trimmed };
  const name = match[1].trim().replace(/^["']|["']$/gu, "");
  return name ? { name, email: match[2].trim() } : { email: match[2].trim() };
}

@Injectable()
export class EmailService {
  private processing: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: InMemoryStore,
    @Inject(EMAIL_PROVIDER) private readonly provider: EmailProvider,
    @Optional() private readonly persistence?: PersistenceService,
    @Optional() private readonly metrics?: MetricsService
  ) {}

  async enqueue(message: EmailMessage, transaction?: Prisma.TransactionClient): Promise<EmailDeliveryRecord> {
    const existing = [...this.store.emailDeliveries.values()].find((item) => item.idempotencyKey === message.idempotencyKey);
    if (existing) return existing;

    const now = this.store.now();
    const delivery: EmailDeliveryRecord = {
      id: this.store.id("email"),
      templateKey: message.templateKey,
      recipient: message.to,
      entityType: message.entityType,
      entityId: message.entityId,
      idempotencyKey: message.idempotencyKey,
      status: "QUEUED",
      attemptCount: 0,
      payload: { subject: message.subject, text: message.text, html: message.html },
      createdAt: now,
      updatedAt: now
    };
    const persisted = this.persistence?.isEnabled() ? await this.persistence.enqueueEmail(delivery, transaction) : delivery;
    this.store.emailDeliveries.set(persisted.id, persisted);
    this.metrics?.increment("camera_rental_email_enqueued_total", { template: message.templateKey });
    return persisted;
  }

  async retry(id: string, transaction?: Prisma.TransactionClient): Promise<EmailDeliveryRecord> {
    const delivery = this.store.emailDeliveries.get(id);
    if (!delivery) throw new NotFoundException({ code: "EMAIL_NOT_FOUND", message: "Email delivery was not found." });
    if (delivery.status === "SENT") throw new ConflictException({ code: "EMAIL_ALREADY_SENT", message: "This email delivery has already succeeded." });
    if (delivery.status === "QUEUED") return this.toPublic(delivery);
    if (delivery.status === "PROCESSING") throw new ConflictException({ code: "EMAIL_IN_PROGRESS", message: "This email delivery is currently being processed." });
    const persisted = this.persistence?.isEnabled() ? await this.persistence.requeueEmailDelivery(id, transaction) : undefined;
    const next = persisted ?? { ...delivery, status: "QUEUED" as const, lastError: undefined, nextAttemptAt: undefined, lockedBy: undefined, lockedUntil: undefined, updatedAt: this.store.now() };
    this.store.emailDeliveries.set(next.id, next);
    return this.toPublic(next);
  }

  async processQueued(limit = 20, transaction?: Prisma.TransactionClient): Promise<number> {
    const run = this.processing.then(async () => {
      if (this.persistence?.isEnabled()) {
        const claimed = await this.persistence.claimEmailDeliveries(limit, transaction);
        claimed.forEach((delivery) => this.store.emailDeliveries.set(delivery.id, delivery));
        for (const delivery of claimed) await this.deliver(delivery, this.messageFor(delivery), true, transaction);
        return claimed.length;
      }
      const now = Date.now();
      const pending = [...this.store.emailDeliveries.values()]
        .filter((delivery) => delivery.status === "QUEUED")
        .filter((delivery) => !delivery.nextAttemptAt || new Date(delivery.nextAttemptAt).getTime() <= now)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .slice(0, Math.max(1, limit));
      for (const delivery of pending) await this.deliver(delivery, this.messageFor(delivery));
      return pending.length;
    });
    this.processing = run.then(() => undefined, () => undefined);
    return run;
  }

  list(status?: string): EmailDeliveryRecord[] {
    return [...this.store.emailDeliveries.values()]
      .filter((item) => !status || item.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((item) => this.toPublic(item));
  }

  private async deliver(delivery: EmailDeliveryRecord, message: EmailMessage, claimed = false, transaction?: Prisma.TransactionClient): Promise<void> {
    if (!claimed) {
      delivery.status = "PROCESSING";
      delivery.attemptCount += 1;
    }
    delivery.updatedAt = this.store.now();
    try {
      const result = await this.provider.send(message);
      delivery.status = "SENT";
      delivery.providerMessageId = result.providerMessageId;
      delivery.sentAt = this.store.now();
      delivery.lastError = undefined;
      delivery.nextAttemptAt = undefined;
      delivery.lockedBy = undefined;
      delivery.lockedUntil = undefined;
    } catch (error) {
      delivery.lastError = error instanceof Error ? error.message : "Email provider failed.";
      const maxAttempts = this.maxAttempts();
      if (delivery.attemptCount >= maxAttempts) {
        delivery.status = "FAILED";
        delivery.nextAttemptAt = undefined;
      } else {
        delivery.status = "QUEUED";
        const backoffMs = Math.min(15 * 60 * 1000, 2 ** Math.max(0, delivery.attemptCount - 1) * 1000);
        delivery.nextAttemptAt = new Date(Date.now() + backoffMs).toISOString();
      }
      delivery.lockedBy = undefined;
      delivery.lockedUntil = undefined;
    }
    delivery.updatedAt = this.store.now();
    if (claimed && this.persistence?.isEnabled()) await this.persistence.finalizeEmailDelivery(delivery, transaction);
    this.metrics?.increment(delivery.status === "SENT" ? "camera_rental_email_sent_total" : "camera_rental_email_failed_total", { template: delivery.templateKey });
  }

  private messageFor(delivery: EmailDeliveryRecord): EmailMessage {
    const payload = delivery.payload ?? { subject: delivery.templateKey, text: "Camera Rental notification", html: "<p>Camera Rental notification</p>" };
    return { templateKey: delivery.templateKey, to: delivery.recipient, entityType: delivery.entityType, entityId: delivery.entityId, idempotencyKey: delivery.idempotencyKey, ...payload };
  }

  private maxAttempts(): number {
    const configured = Number(process.env.EMAIL_MAX_ATTEMPTS ?? 5);
    return Number.isFinite(configured) && configured >= 1 ? Math.floor(configured) : 5;
  }

  private toPublic(delivery: EmailDeliveryRecord): EmailDeliveryRecord {
    const { payload: _payload, nextAttemptAt: _nextAttemptAt, lockedBy: _lockedBy, lockedUntil: _lockedUntil, ...publicDelivery } = delivery;
    return publicDelivery;
  }
}
