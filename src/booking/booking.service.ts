import { BadRequestException, ConflictException, GoneException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomBytes } from "node:crypto";
import { AuditService } from "../core/audit.service";
import { addDays, datesOverlap, normalizeDateRange, todayDate } from "../core/date";
import { BookingRequestRecord, InMemoryStore, RentalRecord, RentalStatus } from "../core/in-memory.store";
import { EmailService } from "../core/email.service";
import { EquipmentService } from "../equipment/equipment.service";
import { AvailabilityService } from "../availability/availability.service";
import { PersistenceService } from "../persistence/persistence.service";
import { BookingEstimateAdjustmentDto, CreateBookingRequestDto, RejectBookingDto, RentalActionDto } from "./booking.dto";

const ACTIVE_RENTAL_STATUSES: RentalStatus[] = ["CONFIRMED", "PICKED_UP", "OVERDUE"];

@Injectable()
export class BookingService {
  private transitionQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly store: InMemoryStore,
    private readonly equipmentService: EquipmentService,
    private readonly availabilityService: AvailabilityService,
    private readonly auditService: AuditService,
    private readonly emailService: EmailService,
    @Optional() private readonly persistence?: PersistenceService
  ) {}

  async create(input: CreateBookingRequestDto, transaction?: Prisma.TransactionClient) {
    if (transaction && this.persistence) return this.persistence.withDomainTransaction((activeTransaction) => this.createInStore(input, activeTransaction), undefined, undefined, transaction);
    if (this.persistence?.isEnabled()) return this.persistence.withDomainTransaction((activeTransaction) => this.createInStore(input, activeTransaction));
    return this.createInStore(input);
  }

  private async createInStore(input: CreateBookingRequestDto, transaction?: Prisma.TransactionClient) {
    if (input.honeypot?.trim()) throw new BadRequestException({ code: "BOT_DETECTED", message: "Unable to submit this request." });
    if (!input.termsAccepted || !input.privacyAccepted) {
      throw new BadRequestException({ code: "CONSENT_REQUIRED", message: "Rental terms and privacy consent are required." });
    }
    const range = normalizeDateRange(input.startDate, input.endDate);
    this.assertBookingWindow(range.startDate, range.chargeableDays);
    const availability = this.availabilityService.check({ equipmentIds: input.equipmentIds, startDate: input.startDate, endDate: input.endDate });
    if (!availability.available) throw new ConflictException({ code: "AVAILABILITY_CONFLICT", message: "One or more items are no longer available for these dates.", fields: { equipmentIds: availability.data.filter((item) => !item.available).map((item) => item.equipmentId) } });

    const estimate = this.equipmentService.estimate(input.equipmentIds, input.startDate, input.endDate);
    const statusToken = randomBytes(32).toString("base64url");
    const now = this.store.now();
    const referenceCode = transaction && this.persistence?.isEnabled() ? await this.persistence.nextReference("CR", transaction) : this.store.reference("CR");
    const record: BookingRequestRecord = {
      id: this.store.id("booking"),
      referenceCode,
      statusTokenHash: this.hash(statusToken),
      equipmentIds: [...input.equipmentIds],
      items: estimate.lineItems.map((lineItem) => {
        const equipment = this.equipmentService.findById(lineItem.equipmentId);
        return {
          id: this.store.id("booking_item"),
          equipmentId: equipment.id,
          equipmentName: equipment.name,
          inventoryCode: equipment.inventoryCode,
          dailyRateMinor: lineItem.dailyRateMinor,
          chargeableDays: lineItem.chargeableDays,
          lineTotalMinor: lineItem.lineTotalMinor
        };
      }),
      customerName: input.customerName.trim(),
      email: input.email.trim().toLowerCase(),
      mobile: input.mobile.trim(),
      company: input.company?.trim() || undefined,
      intendedUse: input.intendedUse.trim(),
      customerNote: input.customerNote?.trim() || undefined,
      preferredPickupTime: input.preferredPickupTime,
      startDate: input.startDate,
      endDate: input.endDate,
      status: "PENDING",
      subtotalMinor: estimate.subtotalMinor,
      adjustmentMinor: 0,
      totalMinor: estimate.subtotalMinor,
      currency: estimate.currency,
      pricingSnapshot: estimate,
      termsVersion: this.store.settings.termsVersion,
      termsAcceptedAt: now,
      privacyAcceptedAt: now,
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      createdAt: now,
      updatedAt: now,
      version: 1
    };
    this.store.bookings.set(record.id, record);
    if (transaction && this.persistence?.isEnabled()) await this.persistence.persistBooking(record, transaction);
    this.auditService.record({ action: "booking_request.created", entityType: "booking_request", entityId: record.id, after: this.safeBooking(record) });
    await this.enqueueBookingEmail(record, statusToken, "booking_requested", "Your Camera Rental request was received.", transaction);
    await this.emailService.enqueue({
      templateKey: "admin_booking_requested",
      to: this.store.settings.contactEmail,
      entityType: "booking_request",
      entityId: record.id,
      idempotencyKey: `booking:${record.id}:admin_requested`,
      subject: `New booking request ${record.referenceCode}`,
      text: `${record.referenceCode} from ${record.customerName} for ${record.startDate} to ${record.endDate}.`,
      html: `<p>${record.referenceCode} from ${record.customerName} for ${record.startDate} to ${record.endDate}.</p>`
    }, transaction);
    return { ...this.publicStatus(record), statusToken, statusUrl: `/booking/${statusToken}` };
  }

  publicStatusByToken(token: string) {
    const hash = this.hash(token);
    const record = [...this.store.bookings.values()].find((booking) => booking.statusTokenHash === hash);
    if (!record) throw new NotFoundException({ code: "BOOKING_STATUS_NOT_FOUND", message: "This booking status link is invalid or expired." });
    if (new Date(record.expiresAt).getTime() <= Date.now()) {
      if (record.status === "PENDING") {
        record.status = "EXPIRED";
        record.updatedAt = this.store.now();
      }
      throw new GoneException({ code: "BOOKING_STATUS_EXPIRED", message: "This booking status link has expired." });
    }
    return this.publicStatus(record);
  }

  async runScheduledNotifications(transaction?: Prisma.TransactionClient): Promise<number> {
    this.syncOverdue();
    const today = todayDate();
    const tomorrow = addDays(today, 1);
    let queued = 0;
    for (const rental of this.store.rentals.values()) {
      const booking = this.store.bookings.get(rental.bookingRequestId);
      if (!booking) continue;
      if (rental.status === "CONFIRMED" && rental.plannedStart === tomorrow) {
        queued += await this.enqueueScheduledEmail(booking, "pickup_reminder", `Pickup reminder for ${booking.referenceCode}`, `Your Camera Rental pickup is scheduled for ${rental.plannedStart}.`, "pickup", transaction);
      }
      if (["CONFIRMED", "PICKED_UP"].includes(rental.status) && rental.plannedEnd === tomorrow) {
        queued += await this.enqueueScheduledEmail(booking, "return_reminder", `Return reminder for ${booking.referenceCode}`, `Your Camera Rental return is scheduled for ${rental.plannedEnd}.`, "return", transaction);
      }
      if (rental.status === "OVERDUE") {
        queued += await this.enqueueScheduledEmail(booking, "rental_overdue", `Overdue rental ${booking.referenceCode}`, `The rental for ${booking.referenceCode} is overdue. Please contact the rental desk to arrange return.`, `overdue:${today}`, transaction);
      }
    }
    return queued;
  }

  adminList(filters: { status?: string; search?: string; startDate?: string; endDate?: string } = {}) {
    const search = filters.search?.trim().toLowerCase();
    const data = [...this.store.bookings.values()]
      .filter((booking) => !filters.status || booking.status === filters.status)
      .filter((booking) => !search || [booking.referenceCode, booking.customerName, booking.email, ...booking.items.map((item) => item.equipmentName)].some((value) => value.toLowerCase().includes(search)))
      .filter((booking) => !filters.startDate || booking.endDate >= filters.startDate)
      .filter((booking) => !filters.endDate || booking.startDate <= filters.endDate)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { data: data.map((booking) => this.adminView(booking)), meta: { count: data.length } };
  }

  adminDetail(id: string) {
    const booking = this.findBooking(id);
    return { ...this.adminView(booking), conflicts: this.conflictsFor(booking), audit: this.auditService.list("booking_request", id) };
  }

  dashboard() {
    this.syncOverdue();
    const today = todayDate();
    const pending = [...this.store.bookings.values()].filter((booking) => booking.status === "PENDING");
    const rentals = [...this.store.rentals.values()];
    const pickupsDueToday = rentals.filter((rental) => rental.status === "CONFIRMED" && rental.plannedStart === today);
    const returnsDueToday = rentals.filter((rental) => ["CONFIRMED", "PICKED_UP", "OVERDUE"].includes(rental.status) && rental.plannedEnd === today);
    const overdue = rentals.filter((rental) => rental.status === "OVERDUE");
    return {
      asOf: this.store.now(),
      data: {
        pendingRequests: pending.length,
        pickupsDueToday: pickupsDueToday.length,
        returnsDueToday: returnsDueToday.length,
        overdueRentals: overdue.length,
        newInquiries: [...this.store.inquiries.values()].filter((inquiry) => inquiry.status === "NEW").length,
        recentRequests: [...this.store.bookings.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 8).map((booking) => this.adminView(booking)),
        pickups: pickupsDueToday.map((rental) => this.rentalView(rental)),
        returns: returnsDueToday.map((rental) => this.rentalView(rental)),
        overdue: overdue.map((rental) => this.rentalView(rental))
      }
    };
  }

  async approve(id: string, actorId: string, transaction?: Prisma.TransactionClient) {
    return this.withTransitionLock(async () => {
      const booking = this.findBooking(id);
      if (booking.status !== "PENDING") throw new ConflictException({ code: "BOOKING_INVALID_STATE", message: "Only pending requests can be approved." });
      const beforeRecord = { ...booking };
      const existingRentalIds = new Set(this.store.rentals.keys());
      const run = async (transaction?: Prisma.TransactionClient) => {
        const availability = this.availabilityService.check({ equipmentIds: booking.equipmentIds, startDate: booking.startDate, endDate: booking.endDate, excludeBookingId: booking.id });
        if (!availability.available) throw new ConflictException({ code: "AVAILABILITY_CONFLICT", message: "One or more items are no longer available for these dates.", fields: { equipmentIds: availability.data.filter((item) => !item.available).map((item) => item.equipmentId) } });
        const before = this.safeBooking(booking);
        const approvedBooking: BookingRequestRecord = {
          ...booking,
          status: "APPROVED",
          decidedBy: actorId,
          decidedAt: this.store.now(),
          updatedAt: this.store.now(),
          version: booking.version + 1
        };
        const rental: RentalRecord = {
          id: this.store.id("rental"),
          bookingRequestId: booking.id,
          status: "CONFIRMED",
          plannedStart: booking.startDate,
          plannedEnd: booking.endDate,
          approvedBy: actorId,
          createdAt: this.store.now(),
          updatedAt: this.store.now(),
          version: 1
        };
        await this.persistence?.reserveApproval(approvedBooking, rental, actorId, transaction);
        Object.assign(booking, approvedBooking);
        this.store.rentals.set(rental.id, rental);
        if (transaction && this.persistence?.isEnabled()) {
          await this.persistence.persistBooking(booking, transaction);
          await this.persistence.persistRental(rental, transaction);
        }
        this.auditService.record({ action: "booking_request.approved", entityType: "booking_request", entityId: id, actorId, before, after: this.safeBooking(booking) });
        await this.enqueueBookingEmail(booking, undefined, "booking_approved", "Your Camera Rental request was approved.", transaction);
        return { booking: this.adminView(booking), rental };
      };
      if (transaction && this.persistence) return this.persistence.withDomainTransaction(run, () => {
        Object.assign(booking, beforeRecord);
        for (const rentalId of this.store.rentals.keys()) if (!existingRentalIds.has(rentalId)) this.store.rentals.delete(rentalId);
      }, undefined, transaction);
      if (!this.persistence?.isEnabled()) return run();
      return this.persistence.withDomainTransaction(
        run,
        () => {
          Object.assign(booking, beforeRecord);
          for (const rentalId of this.store.rentals.keys()) if (!existingRentalIds.has(rentalId)) this.store.rentals.delete(rentalId);
        },
        Prisma.TransactionIsolationLevel.Serializable
      );
    });
  }

  async reject(id: string, input: RejectBookingDto, actorId: string, transaction?: Prisma.TransactionClient) {
    return this.withTransitionLock(async () => {
      const booking = this.findBooking(id);
      if (booking.status !== "PENDING") throw new ConflictException({ code: "BOOKING_INVALID_STATE", message: "Only pending requests can be rejected." });
      const beforeRecord = { ...booking };
      const run = async (transaction?: Prisma.TransactionClient) => {
        const before = this.safeBooking(booking);
        booking.status = "REJECTED";
        booking.decisionReason = input.reason.trim();
        booking.adminNote = input.internalNote?.trim() || undefined;
        booking.decidedBy = actorId;
        booking.decidedAt = this.store.now();
        booking.updatedAt = this.store.now();
        booking.version += 1;
        if (transaction && this.persistence?.isEnabled()) await this.persistence.persistBooking(booking, transaction);
        this.auditService.record({ action: "booking_request.rejected", entityType: "booking_request", entityId: id, actorId, before, after: this.safeBooking(booking) });
        await this.enqueueBookingEmail(booking, undefined, "booking_rejected", "Your Camera Rental request has an update.", transaction);
        return { booking: this.adminView(booking) };
      };
      if (transaction && this.persistence) return this.persistence.withDomainTransaction(run, () => Object.assign(booking, beforeRecord), undefined, transaction);
      if (!this.persistence?.isEnabled()) return run();
      return this.persistence.withDomainTransaction(run, () => Object.assign(booking, beforeRecord));
    });
  }

  async cancel(id: string, actorId: string, transaction?: Prisma.TransactionClient) {
    return this.withTransitionLock(async () => {
      const booking = this.findBooking(id);
      if (!["PENDING", "APPROVED"].includes(booking.status)) throw new ConflictException({ code: "BOOKING_INVALID_STATE", message: "This request cannot be cancelled." });
      const rental = this.rentalForBooking(booking.id);
      if (rental && rental.status !== "CONFIRMED") throw new ConflictException({ code: "RENTAL_INVALID_STATE", message: "A picked-up rental cannot be cancelled." });
      const beforeRecord = { ...booking };
      const beforeRental = rental ? { ...rental } : undefined;
      const run = async (transaction?: Prisma.TransactionClient) => {
        const before = this.safeBooking(booking);
        booking.status = "CANCELLED";
        booking.decidedBy = actorId;
        booking.decidedAt = this.store.now();
        booking.updatedAt = this.store.now();
        booking.version += 1;
        if (rental) {
          rental.status = "CANCELLED";
          rental.updatedAt = this.store.now();
          rental.version += 1;
        }
        if (transaction && this.persistence?.isEnabled()) {
          await this.persistence.persistBooking(booking, transaction);
          if (rental) await this.persistence.persistRental(rental, transaction);
        }
        this.auditService.record({ action: "booking_request.cancelled", entityType: "booking_request", entityId: id, actorId, before, after: this.safeBooking(booking) });
        await this.enqueueBookingEmail(booking, undefined, "booking_cancelled", "Your Camera Rental request was cancelled.", transaction);
        return { booking: this.adminView(booking), rental };
      };
      if (transaction && this.persistence) return this.persistence.withDomainTransaction(run, () => {
        Object.assign(booking, beforeRecord);
        if (rental && beforeRental) Object.assign(rental, beforeRental);
      }, undefined, transaction);
      if (!this.persistence?.isEnabled()) return run();
      return this.persistence.withDomainTransaction(run, () => {
        Object.assign(booking, beforeRecord);
        if (rental && beforeRental) Object.assign(rental, beforeRental);
      });
    });
  }

  async adjustEstimate(id: string, input: BookingEstimateAdjustmentDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const booking = this.findBooking(id);
    if (booking.status !== "PENDING") throw new ConflictException({ code: "BOOKING_INVALID_STATE", message: "Only pending requests can be adjusted." });
    const beforeRecord = { ...booking };
    const auditIds = new Set(this.store.auditLogs.map((audit) => audit.id));
    const run = async (activeTransaction?: Prisma.TransactionClient) => {
      const before = this.safeBooking(booking);
      booking.adjustmentMinor = input.adjustmentMinor;
      booking.totalMinor = booking.subtotalMinor + input.adjustmentMinor;
      booking.adminNote = input.reason.trim();
      booking.pricingSnapshot = { ...(booking.pricingSnapshot as Record<string, unknown>), adjustmentMinor: booking.adjustmentMinor, totalMinor: booking.totalMinor, adjustmentReason: input.reason.trim() };
      booking.updatedAt = this.store.now();
      booking.version += 1;
      if (activeTransaction && this.persistence?.isEnabled()) await this.persistence.persistBooking(booking, activeTransaction);
      this.auditService.record({ action: "booking_request.estimate_adjusted", entityType: "booking_request", entityId: id, actorId, before, after: this.safeBooking(booking) });
      return { booking: this.adminView(booking) };
    };
    const rollback = () => {
      Object.assign(booking, beforeRecord);
      this.removeNewAudits(auditIds);
    };
    if (transaction && this.persistence) return this.persistence.withDomainTransaction(run, rollback, undefined, transaction);
    if (!this.persistence?.isEnabled()) return run();
    return this.persistence.withDomainTransaction(run, rollback);
  }

  listRentals(filters: { status?: string; startDate?: string; endDate?: string } = {}) {
    this.syncOverdue();
    const data = [...this.store.rentals.values()]
      .filter((rental) => !filters.status || rental.status === filters.status)
      .filter((rental) => !filters.startDate || rental.plannedEnd >= filters.startDate)
      .filter((rental) => !filters.endDate || rental.plannedStart <= filters.endDate)
      .sort((a, b) => a.plannedStart.localeCompare(b.plannedStart));
    return { data: data.map((rental) => this.rentalView(rental)), meta: { count: data.length } };
  }

  rentalDetail(id: string) {
    const rental = this.findRental(id);
    const booking = this.findBooking(rental.bookingRequestId);
    return { ...this.rentalView(rental), audit: this.auditService.list("rental", id), booking: this.adminView(booking) };
  }

  async pickup(id: string, input: RentalActionDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const rental = this.findRental(id);
    if (rental.status !== "CONFIRMED") throw new ConflictException({ code: "RENTAL_INVALID_STATE", message: "Only confirmed rentals can be picked up." });
    const before = { ...rental };
    const auditIds = new Set(this.store.auditLogs.map((audit) => audit.id));
    try {
      rental.status = "PICKED_UP";
      rental.pickedUpAt = this.store.now();
      rental.pickupNote = input.note?.trim();
      rental.conditionOut = input.condition;
      rental.updatedAt = this.store.now();
      rental.version += 1;
      if (transaction && this.persistence?.isEnabled()) await this.persistence.persistRental(rental, transaction);
      this.auditService.record({ action: "rental.picked_up", entityType: "rental", entityId: id, actorId, before, after: rental });
      if (transaction) await this.persistence?.flush(transaction);
      return { rental: this.rentalView(rental) };
    } catch (error) {
      Object.assign(rental, before);
      this.removeNewAudits(auditIds);
      throw error;
    }
  }

  async returnRental(id: string, input: RentalActionDto, actorId: string, transaction?: Prisma.TransactionClient) {
    const rental = this.findRental(id);
    if (!["CONFIRMED", "PICKED_UP", "OVERDUE"].includes(rental.status)) throw new ConflictException({ code: "RENTAL_INVALID_STATE", message: "This rental cannot be returned." });
    const before = { ...rental };
    const auditIds = new Set(this.store.auditLogs.map((audit) => audit.id));
    try {
      rental.status = "RETURNED";
      rental.returnedAt = this.store.now();
      rental.returnNote = input.note?.trim();
      rental.conditionIn = input.condition;
      rental.updatedAt = this.store.now();
      rental.version += 1;
      if (transaction && this.persistence?.isEnabled()) await this.persistence.persistRental(rental, transaction);
      this.auditService.record({ action: "rental.returned", entityType: "rental", entityId: id, actorId, before, after: rental });
      if (transaction) await this.persistence?.flush(transaction);
      return { rental: this.rentalView(rental) };
    } catch (error) {
      Object.assign(rental, before);
      this.removeNewAudits(auditIds);
      throw error;
    }
  }

  async cancelRental(id: string, actorId: string, transaction?: Prisma.TransactionClient) {
    const rental = this.findRental(id);
    if (rental.status !== "CONFIRMED") throw new ConflictException({ code: "RENTAL_INVALID_STATE", message: "Only confirmed rentals can be cancelled." });
    const booking = this.findBooking(rental.bookingRequestId);
    const beforeRental = { ...rental };
    const beforeBooking = { ...booking };
    const auditIds = new Set(this.store.auditLogs.map((audit) => audit.id));
    try {
      rental.status = "CANCELLED";
      rental.updatedAt = this.store.now();
      rental.version += 1;
      booking.status = "CANCELLED";
      booking.updatedAt = this.store.now();
      booking.version += 1;
      if (transaction && this.persistence?.isEnabled()) {
        await this.persistence.persistRental(rental, transaction);
        await this.persistence.persistBooking(booking, transaction);
      }
      this.auditService.record({ action: "rental.cancelled", entityType: "rental", entityId: id, actorId, after: rental });
      if (transaction) await this.persistence?.flush(transaction);
      return { rental: this.rentalView(rental), booking: this.adminView(booking) };
    } catch (error) {
      Object.assign(rental, beforeRental);
      Object.assign(booking, beforeBooking);
      this.removeNewAudits(auditIds);
      throw error;
    }
  }

  private findBooking(id: string): BookingRequestRecord {
    const booking = this.store.bookings.get(id);
    if (!booking) throw new NotFoundException({ code: "BOOKING_NOT_FOUND", message: "Booking request was not found." });
    return booking;
  }

  private findRental(id: string): RentalRecord {
    const rental = this.store.rentals.get(id);
    if (!rental) throw new NotFoundException({ code: "RENTAL_NOT_FOUND", message: "Rental was not found." });
    return rental;
  }

  private rentalForBooking(bookingId: string): RentalRecord | undefined {
    return [...this.store.rentals.values()].find((rental) => rental.bookingRequestId === bookingId);
  }

  private publicStatus(booking: BookingRequestRecord) {
    return {
      referenceCode: booking.referenceCode,
      status: booking.status,
      customerName: booking.customerName,
      startDate: booking.startDate,
      endDate: booking.endDate,
      items: booking.items.map((item) => ({ equipmentId: item.equipmentId, name: item.equipmentName, dailyRateMinor: item.dailyRateMinor, lineTotalMinor: item.lineTotalMinor })),
      subtotalMinor: booking.subtotalMinor,
      adjustmentMinor: booking.adjustmentMinor,
      totalMinor: booking.totalMinor,
      currency: booking.currency,
      decisionReason: booking.decisionReason,
      expiresAt: booking.expiresAt,
      rentalStatus: this.rentalForBooking(booking.id)?.status
    };
  }

  private adminView(booking: BookingRequestRecord) {
    return {
      ...this.publicStatus(booking),
      id: booking.id,
      email: booking.email,
      mobile: booking.mobile,
      company: booking.company,
      intendedUse: booking.intendedUse,
      customerNote: booking.customerNote,
      preferredPickupTime: booking.preferredPickupTime,
      adminNote: booking.adminNote,
      decidedBy: booking.decidedBy,
      decidedAt: booking.decidedAt,
      createdAt: booking.createdAt,
      updatedAt: booking.updatedAt,
      version: booking.version,
      rental: this.rentalForBooking(booking.id)
    };
  }

  private rentalView(rental: RentalRecord) {
    const booking = this.findBooking(rental.bookingRequestId);
    return { ...rental, referenceCode: booking.referenceCode, customerName: booking.customerName, equipment: booking.items.map((item) => ({ id: item.equipmentId, name: item.equipmentName })) };
  }

  private conflictsFor(booking: BookingRequestRecord) {
    return booking.equipmentIds.flatMap((equipmentId) => {
      const reasons = this.availabilityService.reasonsFor(equipmentId, booking.startDate, booking.endDate, booking.id);
      return reasons.length ? [{ equipmentId, reasons }] : [];
    });
  }

  private safeBooking(booking: BookingRequestRecord) {
    const { statusTokenHash: _statusTokenHash, ...safe } = booking;
    return safe;
  }

  private async enqueueBookingEmail(booking: BookingRequestRecord, statusToken: string | undefined, templateKey: string, subject: string, transaction?: Prisma.TransactionClient): Promise<void> {
    const statusInstruction = statusToken
      ? `Keep this private status link for updates: /booking/${statusToken}.`
      : "Use the original private status link from your request email for updates.";
    await this.emailService.enqueue({
      templateKey,
      to: booking.email,
      entityType: "booking_request",
      entityId: booking.id,
      idempotencyKey: `booking:${booking.id}:${templateKey}`,
      subject,
      text: `${subject} Reference ${booking.referenceCode}. Dates: ${booking.startDate} to ${booking.endDate}. Status: ${booking.status}. ${statusInstruction}`,
      html: `<p>${subject}</p><p>Reference ${booking.referenceCode}. Dates: ${booking.startDate} to ${booking.endDate}.</p><p>Status: ${booking.status}.</p><p>${statusInstruction}</p>`
    }, transaction);
  }

  private async enqueueScheduledEmail(booking: BookingRequestRecord, templateKey: string, subject: string, text: string, eventKey: string, transaction?: Prisma.TransactionClient): Promise<number> {
    const idempotencyKey = `booking:${booking.id}:${templateKey}:${eventKey}`;
    if ([...this.store.emailDeliveries.values()].some((delivery) => delivery.idempotencyKey === idempotencyKey)) return 0;
    await this.emailService.enqueue({
      templateKey,
      to: booking.email,
      entityType: "booking_request",
      entityId: booking.id,
      idempotencyKey,
      subject,
      text,
      html: `<p>${text}</p>`
    }, transaction);
    return 1;
  }

  private assertBookingWindow(startDate: string, chargeableDays: number): void {
    if (chargeableDays < this.store.settings.minRentalDays) throw new BadRequestException({ code: "MIN_RENTAL_DAYS", message: `Rentals must be at least ${this.store.settings.minRentalDays} day(s).` });
    const today = todayDate();
    const leadDate = new Date(`${today}T00:00:00.000Z`);
    leadDate.setUTCDate(leadDate.getUTCDate() + this.store.settings.bookingLeadDays);
    const minimumStart = leadDate.toISOString().slice(0, 10);
    if (startDate < minimumStart) throw new BadRequestException({ code: "BOOKING_LEAD_TIME", message: "The selected start date is too soon." });
    const maxDate = new Date(`${today}T00:00:00.000Z`);
    maxDate.setUTCDate(maxDate.getUTCDate() + this.store.settings.maxAdvanceDays);
    if (startDate > maxDate.toISOString().slice(0, 10)) throw new BadRequestException({ code: "BOOKING_WINDOW", message: "The selected start date is outside the booking window." });
  }

  private syncOverdue(): void {
    const today = todayDate();
    for (const rental of this.store.rentals.values()) {
      if (["CONFIRMED", "PICKED_UP"].includes(rental.status) && rental.plannedEnd < today) {
        rental.status = "OVERDUE";
        rental.updatedAt = this.store.now();
        rental.version += 1;
      }
    }
  }

  private async withTransitionLock<T>(operation: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const previous = this.transitionQueue;
    this.transitionQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private removeNewAudits(existingIds: Set<string>): void {
    for (let index = this.store.auditLogs.length - 1; index >= 0; index -= 1) {
      if (!existingIds.has(this.store.auditLogs[index]?.id ?? "")) this.store.auditLogs.splice(index, 1);
    }
  }

  private hash(value: string): string {
    return createHash("sha256").update(value).digest("hex");
  }
}
