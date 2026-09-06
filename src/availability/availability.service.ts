import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../core/audit.service";
import { datesOverlap, normalizeDateRange } from "../core/date";
import { AvailabilityBlockRecord, AvailabilityBlockType, InMemoryStore, RentalStatus } from "../core/in-memory.store";
import { EquipmentService } from "../equipment/equipment.service";
import { AvailabilityBlockUpdateDto } from "./availability.dto";

const ACTIVE_RENTAL_STATUSES: RentalStatus[] = ["CONFIRMED", "PICKED_UP", "OVERDUE"];

@Injectable()
export class AvailabilityService {
  constructor(
    private readonly store: InMemoryStore,
    private readonly equipmentService: EquipmentService,
    private readonly auditService: AuditService
  ) {}

  check(input: { equipmentIds: string[]; startDate: string; endDate: string; excludeBookingId?: string }) {
    const range = normalizeDateRange(input.startDate, input.endDate);
    const results = input.equipmentIds.map((equipmentId) => {
      const equipment = this.equipmentService.findPublicById(equipmentId);
      const reasons = this.reasonsFor(equipmentId, range.startDate, range.endDate, input.excludeBookingId);
      return {
        equipmentId,
        slug: equipment.slug,
        name: equipment.name,
        available: reasons.length === 0,
        reasons
      };
    });
    return {
      startDate: range.startDate,
      endDate: range.endDate,
      chargeableDays: range.chargeableDays,
      data: results,
      available: results.every((item) => item.available)
    };
  }

  listBlocks(equipmentId: string): AvailabilityBlockRecord[] {
    this.equipmentService.findById(equipmentId);
    return [...this.store.availabilityBlocks.values()]
      .filter((block) => block.equipmentId === equipmentId)
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
  }

  blockById(id: string): AvailabilityBlockRecord {
    const block = this.store.availabilityBlocks.get(id);
    if (!block) throw new NotFoundException({ code: "AVAILABILITY_BLOCK_NOT_FOUND", message: "Availability block was not found." });
    return block;
  }

  /** Restores a block after a failed database transaction. */
  restoreBlock(block: AvailabilityBlockRecord): void {
    this.store.availabilityBlocks.set(block.id, { ...block });
  }

  /** Removes a newly-created block after a failed database transaction. */
  discardBlock(id: string): void {
    this.store.availabilityBlocks.delete(id);
  }

  createBlock(equipmentId: string, input: { startDate: string; endDate: string; type: AvailabilityBlockType; reason: string }, actorId: string) {
    this.equipmentService.findById(equipmentId);
    normalizeDateRange(input.startDate, input.endDate);
    this.assertNoRentalConflict(equipmentId, input.startDate, input.endDate);
    const now = this.store.now();
    const block: AvailabilityBlockRecord = {
      id: this.store.id("block"),
      equipmentId,
      startDate: input.startDate,
      endDate: input.endDate,
      type: input.type,
      reason: input.reason,
      createdBy: actorId,
      createdAt: now,
      updatedAt: now,
      version: 1
    };
    this.store.availabilityBlocks.set(block.id, block);
    this.auditService.record({ action: "availability_block.created", entityType: "availability_block", entityId: block.id, actorId, after: block });
    return block;
  }

  updateBlock(id: string, input: AvailabilityBlockUpdateDto, actorId: string) {
    const existing = this.store.availabilityBlocks.get(id);
    if (!existing) throw new NotFoundException({ code: "AVAILABILITY_BLOCK_NOT_FOUND", message: "Availability block was not found." });
    if (input.version !== undefined && input.version !== existing.version) {
      throw new ConflictException({ code: "VERSION_CONFLICT", message: "This availability block changed; refresh before saving." });
    }
    const startDate = input.startDate ?? existing.startDate;
    const endDate = input.endDate ?? existing.endDate;
    normalizeDateRange(startDate, endDate);
    this.assertNoRentalConflict(existing.equipmentId, startDate, endDate, id);
    const before = { ...existing };
    const updated: AvailabilityBlockRecord = {
      ...existing,
      startDate,
      endDate,
      type: input.type ?? existing.type,
      reason: input.reason ?? existing.reason,
      version: existing.version + 1,
      updatedAt: this.store.now()
    };
    this.store.availabilityBlocks.set(id, updated);
    this.auditService.record({ action: "availability_block.updated", entityType: "availability_block", entityId: id, actorId, before, after: updated });
    return updated;
  }

  deleteBlock(id: string, actorId: string): void {
    const existing = this.store.availabilityBlocks.get(id);
    if (!existing) throw new NotFoundException({ code: "AVAILABILITY_BLOCK_NOT_FOUND", message: "Availability block was not found." });
    this.store.availabilityBlocks.delete(id);
    this.auditService.record({ action: "availability_block.deleted", entityType: "availability_block", entityId: id, actorId, before: existing });
  }

  calendar(startDate: string, endDate: string, equipmentId?: string) {
    normalizeDateRange(startDate, endDate);
    const equipmentIds = equipmentId ? [equipmentId] : this.equipmentService.adminList().map((item) => item.id);
    if (equipmentId) this.equipmentService.findById(equipmentId);
    const blocks = [...this.store.availabilityBlocks.values()].filter((block) => equipmentIds.includes(block.equipmentId) && datesOverlap(block.startDate, block.endDate, startDate, endDate));
    const rentals = [...this.store.rentals.values()].filter((rental) => ACTIVE_RENTAL_STATUSES.includes(rental.status) && datesOverlap(rental.plannedStart, rental.plannedEnd, startDate, endDate) && this.bookingIncludesEquipment(rental.bookingRequestId, equipmentIds));
    return { startDate, endDate, data: { blocks, rentals } };
  }

  reasonsFor(equipmentId: string, startDate: string, endDate: string, excludeBookingId?: string): string[] {
    const reasons: string[] = [];
    if ([...this.store.availabilityBlocks.values()].some((block) => block.equipmentId === equipmentId && datesOverlap(block.startDate, block.endDate, startDate, endDate))) {
      reasons.push("MANUAL_BLOCK");
    }
    if ([...this.store.rentals.values()].some((rental) => ACTIVE_RENTAL_STATUSES.includes(rental.status) && rental.bookingRequestId !== excludeBookingId && datesOverlap(rental.plannedStart, rental.plannedEnd, startDate, endDate) && this.bookingIncludesEquipment(rental.bookingRequestId, [equipmentId]))) {
      reasons.push("RENTAL");
    }
    return reasons;
  }

  private assertNoRentalConflict(equipmentId: string, startDate: string, endDate: string, excludeBlockId?: string): void {
    const conflict = [...this.store.rentals.values()].find((rental) => ACTIVE_RENTAL_STATUSES.includes(rental.status) && datesOverlap(rental.plannedStart, rental.plannedEnd, startDate, endDate) && this.bookingIncludesEquipment(rental.bookingRequestId, [equipmentId]));
    if (conflict) throw new ConflictException({ code: "RENTAL_CONFLICT", message: "The block overlaps an active rental." });
    const blockConflict = [...this.store.availabilityBlocks.values()].find((block) => block.id !== excludeBlockId && block.equipmentId === equipmentId && datesOverlap(block.startDate, block.endDate, startDate, endDate));
    if (blockConflict) throw new ConflictException({ code: "AVAILABILITY_BLOCK_CONFLICT", message: "The block overlaps another availability block." });
  }

  private bookingIncludesEquipment(bookingRequestId: string, equipmentIds: string[]): boolean {
    const booking = this.store.bookings.get(bookingRequestId);
    return Boolean(booking && booking.equipmentIds.some((id) => equipmentIds.includes(id)));
  }
}
