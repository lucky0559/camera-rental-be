import { BadRequestException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { AuditService } from "../core/audit.service";
import { EmailService } from "../core/email.service";
import { InMemoryStore, InquiryRecord } from "../core/in-memory.store";
import { CreateInquiryDto, UpdateInquiryDto } from "./inquiry.dto";
import { PersistenceService } from "../persistence/persistence.service";

@Injectable()
export class InquiryService {
  constructor(private readonly store: InMemoryStore, private readonly auditService: AuditService, private readonly emailService: EmailService, @Optional() private readonly persistence?: PersistenceService) {}

  async create(input: CreateInquiryDto, transaction?: Prisma.TransactionClient) {
    if (transaction && this.persistence) return this.persistence.withDomainTransaction((activeTransaction) => this.createInStore(input, activeTransaction), undefined, undefined, transaction);
    if (this.persistence?.isEnabled()) return this.persistence.withDomainTransaction((activeTransaction) => this.createInStore(input, activeTransaction));
    return this.createInStore(input);
  }

  private async createInStore(input: CreateInquiryDto, transaction?: Prisma.TransactionClient) {
    if (input.honeypot?.trim()) throw new BadRequestException({ code: "BOT_DETECTED", message: "Unable to submit this request." });
    if (!input.privacyAccepted) throw new BadRequestException({ code: "CONSENT_REQUIRED", message: "Privacy consent is required." });
    const now = this.store.now();
    const referenceCode = transaction && this.persistence?.isEnabled() ? await this.persistence.nextReference("INQ", transaction) : this.store.reference("INQ");
    const inquiry: InquiryRecord = {
      id: this.store.id("inquiry"),
      referenceCode,
      name: input.name.trim(),
      email: input.email.trim().toLowerCase(),
      mobile: input.mobile?.trim() || undefined,
      subject: input.subject.trim(),
      message: input.message.trim(),
      status: "NEW",
      createdAt: now,
      updatedAt: now,
      version: 1
    };
    this.store.inquiries.set(inquiry.id, inquiry);
    if (transaction && this.persistence?.isEnabled()) await this.persistence.persistInquiry(inquiry, transaction);
    this.auditService.record({ action: "inquiry.created", entityType: "inquiry", entityId: inquiry.id, after: inquiry });
    await this.emailService.enqueue({
      templateKey: "inquiry_received",
      to: inquiry.email,
      entityType: "inquiry",
      entityId: inquiry.id,
      idempotencyKey: `inquiry:${inquiry.id}:received`,
      subject: "We received your Camera Rental inquiry.",
      text: `Reference ${inquiry.referenceCode}. We will reply to ${inquiry.email}.`,
      html: `<p>Reference ${inquiry.referenceCode}. We will reply to ${inquiry.email}.</p>`
    }, transaction);
    await this.emailService.enqueue({
      templateKey: "admin_inquiry_received",
      to: this.store.settings.contactEmail,
      entityType: "inquiry",
      entityId: inquiry.id,
      idempotencyKey: `inquiry:${inquiry.id}:admin_received`,
      subject: `New inquiry ${inquiry.referenceCode}`,
      text: `${inquiry.subject} from ${inquiry.name}.`,
      html: `<p>${inquiry.subject} from ${inquiry.name}.</p>`
    }, transaction);
    return { referenceCode: inquiry.referenceCode, status: inquiry.status };
  }

  list(filters: { status?: string; search?: string } = {}) {
    const search = filters.search?.trim().toLowerCase();
    const data = [...this.store.inquiries.values()]
      .filter((inquiry) => !filters.status || inquiry.status === filters.status)
      .filter((inquiry) => !search || [inquiry.referenceCode, inquiry.name, inquiry.email, inquiry.subject, inquiry.message].some((value) => value.toLowerCase().includes(search)))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { data, meta: { count: data.length } };
  }

  detail(id: string) {
    const inquiry = this.find(id);
    return { ...inquiry, audit: this.auditService.list("inquiry", id) };
  }

  async update(id: string, input: UpdateInquiryDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const inquiry = this.find(id);
    if (input.version !== undefined && input.version !== inquiry.version) {
      throw new BadRequestException({ code: "VERSION_CONFLICT", message: "This inquiry changed; refresh before saving." });
    }
    const beforeRecord = { ...inquiry };
    const auditIds = new Set(this.store.auditLogs.map((audit) => audit.id));
    const run = async (activeTransaction?: Prisma.TransactionClient) => {
      const before = { ...inquiry };
      inquiry.status = input.status ?? inquiry.status;
      inquiry.assignedTo = input.assignedTo?.trim() || inquiry.assignedTo;
      inquiry.resolvedAt = inquiry.status === "RESOLVED" ? (inquiry.resolvedAt ?? this.store.now()) : undefined;
      inquiry.updatedAt = this.store.now();
      inquiry.version += 1;
      if (activeTransaction && this.persistence?.isEnabled()) await this.persistence.persistInquiry(inquiry, activeTransaction);
      this.auditService.record({ action: "inquiry.updated", entityType: "inquiry", entityId: id, actorId, before, after: inquiry });
      return inquiry;
    };
    const rollback = () => {
      Object.assign(inquiry, beforeRecord);
      for (let index = this.store.auditLogs.length - 1; index >= 0; index -= 1) {
        if (!auditIds.has(this.store.auditLogs[index]?.id ?? "")) this.store.auditLogs.splice(index, 1);
      }
    };
    if (transaction && this.persistence) return this.persistence.withDomainTransaction(run, rollback, undefined, transaction);
    if (!this.persistence?.isEnabled()) return run();
    return this.persistence.withDomainTransaction(run, rollback);
  }

  private find(id: string): InquiryRecord {
    const inquiry = this.store.inquiries.get(id);
    if (!inquiry) throw new NotFoundException({ code: "INQUIRY_NOT_FOUND", message: "Inquiry was not found." });
    return inquiry;
  }
}
