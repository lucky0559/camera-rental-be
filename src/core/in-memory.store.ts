import { Injectable } from "@nestjs/common";
import { randomUUID } from "node:crypto";

export type BookingStatus = "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED" | "EXPIRED";
export type RentalStatus = "CONFIRMED" | "PICKED_UP" | "RETURNED" | "OVERDUE" | "CANCELLED";
export type AvailabilityBlockType = "MAINTENANCE" | "OWNER_BLOCK" | "REPAIR" | "OTHER";
export type InquiryStatus = "NEW" | "OPEN" | "RESOLVED" | "SPAM";
export type EmailDeliveryStatus = "QUEUED" | "PROCESSING" | "SENT" | "FAILED";

export interface BookingItemRecord {
  id: string;
  equipmentId: string;
  equipmentName: string;
  inventoryCode: string;
  dailyRateMinor: number;
  chargeableDays: number;
  lineTotalMinor: number;
}

export interface BookingRequestRecord {
  id: string;
  referenceCode: string;
  statusTokenHash: string;
  equipmentIds: string[];
  items: BookingItemRecord[];
  customerName: string;
  email: string;
  mobile: string;
  company?: string;
  intendedUse: string;
  customerNote?: string;
  preferredPickupTime?: string;
  startDate: string;
  endDate: string;
  status: BookingStatus;
  subtotalMinor: number;
  adjustmentMinor: number;
  totalMinor: number;
  currency: string;
  pricingSnapshot: unknown;
  termsVersion: string;
  termsAcceptedAt: string;
  privacyAcceptedAt: string;
  adminNote?: string;
  decisionReason?: string;
  decidedBy?: string;
  decidedAt?: string;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface RentalRecord {
  id: string;
  bookingRequestId: string;
  status: RentalStatus;
  plannedStart: string;
  plannedEnd: string;
  pickedUpAt?: string;
  returnedAt?: string;
  pickupNote?: string;
  returnNote?: string;
  conditionOut?: Record<string, unknown>;
  conditionIn?: Record<string, unknown>;
  approvedBy?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AvailabilityBlockRecord {
  id: string;
  equipmentId: string;
  startDate: string;
  endDate: string;
  type: AvailabilityBlockType;
  reason: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface InquiryRecord {
  id: string;
  referenceCode: string;
  name: string;
  email: string;
  mobile?: string;
  subject: string;
  message: string;
  status: InquiryStatus;
  assignedTo?: string;
  resolvedAt?: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface EmailDeliveryRecord {
  id: string;
  templateKey: string;
  recipient: string;
  entityType: string;
  entityId: string;
  idempotencyKey: string;
  status: EmailDeliveryStatus;
  attemptCount: number;
  providerMessageId?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  payload?: {
    subject: string;
    text: string;
    html: string;
  };
  nextAttemptAt?: string;
  lockedBy?: string;
  lockedUntil?: string;
}

export interface AuditLogRecord {
  id: string;
  actorId?: string;
  action: string;
  entityType: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  requestId?: string;
  createdAt: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  email: string;
  role: "ADMIN";
  csrfTokenHash: string;
  createdAt: string;
  expiresAt: string;
}

export interface AdminIdentityRecord {
  userId: string;
  email: string;
  passwordHash: string;
  status: "ACTIVE" | "SUSPENDED";
}

export interface SettingsRecord {
  businessTimezone: string;
  currency: "PHP";
  minRentalDays: number;
  maxAdvanceDays: number;
  bookingLeadDays: number;
  contactEmail: string;
  senderName: string;
  termsVersion: string;
  termsUrl: string;
  privacyUrl: string;
  version: number;
}

export interface IdempotencyRecord {
  requestHash: string;
  statusCode: number;
  response: unknown;
  createdAt: string;
}

@Injectable()
export class InMemoryStore {
  adminIdentity?: AdminIdentityRecord;
  readonly adminUsers = new Map<string, AdminIdentityRecord>();
  readonly bookings = new Map<string, BookingRequestRecord>();
  readonly rentals = new Map<string, RentalRecord>();
  readonly availabilityBlocks = new Map<string, AvailabilityBlockRecord>();
  readonly inquiries = new Map<string, InquiryRecord>();
  readonly emailDeliveries = new Map<string, EmailDeliveryRecord>();
  readonly auditLogs: AuditLogRecord[] = [];
  readonly sessions = new Map<string, SessionRecord>();
  readonly idempotency = new Map<string, IdempotencyRecord>();
  readonly sequences = new Map<string, number>();
  readonly rateLimits = new Map<string, { count: number; resetAt: number }>();
  settings: SettingsRecord = {
    businessTimezone: process.env.BUSINESS_TIMEZONE ?? "Asia/Manila",
    currency: "PHP",
    minRentalDays: 1,
    maxAdvanceDays: 365,
    bookingLeadDays: 0,
    contactEmail: process.env.CONTACT_EMAIL ?? "hello@example.com",
    senderName: process.env.EMAIL_SENDER_NAME ?? "Camera Rental",
    termsVersion: "2026-09-05",
    termsUrl: "/terms",
    privacyUrl: "/privacy",
    version: 1
  };

  id(prefix: string): string {
    return `${prefix}_${randomUUID()}`;
  }

  reference(prefix: string): string {
    const next = (this.sequences.get(prefix) ?? 0) + 1;
    this.sequences.set(prefix, next);
    const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
    return `${prefix}-${date}-${String(next).padStart(4, "0")}`;
  }

  now(): string {
    return new Date().toISOString();
  }
}
