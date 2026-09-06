import { AuditService } from "../core/audit.service";
import { ConflictException } from "@nestjs/common";
import { EmailService, LoggingEmailProvider } from "../core/email.service";
import { addDays, todayDate } from "../core/date";
import { InMemoryStore } from "../core/in-memory.store";
import { EquipmentService } from "../equipment/equipment.service";
import { AvailabilityService } from "../availability/availability.service";
import { CreateBookingRequestDto } from "./booking.dto";
import { BookingService } from "./booking.service";

function services() {
  const store = new InMemoryStore();
  const equipment = new EquipmentService();
  const audit = new AuditService(store);
  const email = new EmailService(store, new LoggingEmailProvider());
  const availability = new AvailabilityService(store, equipment, audit);
  const booking = new BookingService(store, equipment, availability, audit, email);
  return { store, equipment, audit, availability, booking };
}

function request(): CreateBookingRequestDto {
  const startDate = addDays(todayDate(), 5);
  return {
    equipmentIds: ["equipment_sony_a7iv"],
    startDate,
    endDate: addDays(startDate, 2),
    customerName: "Test Customer",
    email: "test@example.com",
    mobile: "09170000000",
    intendedUse: "Editorial shoot",
    termsAccepted: true,
    privacyAccepted: true
  };
}

describe("BookingService", () => {
  it("creates a pending request with a signed status token and notification records", async () => {
    const { store, booking } = services();
    const result = await booking.create(request());
    expect(result.status).toBe("PENDING");
    expect(result.statusToken).toHaveLength(43);
    expect(store.bookings.size).toBe(1);
    expect([...store.emailDeliveries.values()]).toHaveLength(2);
    const requestedEmail = [...store.emailDeliveries.values()].find((delivery) => delivery.templateKey === "booking_requested");
    expect(requestedEmail?.payload?.text).toContain(`/booking/${result.statusToken}`);
    expect(booking.publicStatusByToken(result.statusToken).referenceCode).toBe(result.referenceCode);
  });

  it("approves atomically and blocks the same dates", async () => {
    const { store, booking, availability } = services();
    const created = await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");
    const approval = await booking.approve(record.id, "admin_local");
    expect(approval.rental.status).toBe("CONFIRMED");
    const approvalEmail = [...store.emailDeliveries.values()].find((delivery) => delivery.templateKey === "booking_approved");
    expect(approvalEmail?.payload?.text).toContain("Use the original private status link from your request email for updates.");
    expect(approvalEmail?.payload?.text).not.toContain(`/booking/${record.referenceCode}`);
    expect(availability.check({ equipmentIds: ["equipment_sony_a7iv"], startDate: created.startDate, endDate: created.endDate }).available).toBe(false);
  });

  it("does not mutate the in-memory request when the database reservation conflicts", async () => {
    const { store, equipment, audit, availability } = services();
    const email = new EmailService(store, new LoggingEmailProvider());
    const persistence = {
      isEnabled: () => false,
      reserveApproval: jest.fn().mockRejectedValue(new ConflictException({ code: "AVAILABILITY_CONFLICT" }))
    };
    const booking = new BookingService(store, equipment, availability, audit, email, persistence as never);
    await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");

    await expect(booking.approve(record.id, "admin_local")).rejects.toMatchObject({ response: { code: "AVAILABILITY_CONFLICT" } });
    expect(record.status).toBe("PENDING");
    expect(store.rentals.size).toBe(0);
  });

  it("rejects expired pending status links without exposing booking details", async () => {
    const { store, booking } = services();
    const created = await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");
    record.expiresAt = new Date(Date.now() - 1).toISOString();

    let error: unknown;
    try {
      booking.publicStatusByToken(created.statusToken);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ status: 410, response: { code: "BOOKING_STATUS_EXPIRED", message: "This booking status link has expired." } });

    expect(record.status).toBe("EXPIRED");
  });

  it("rejects expired approved status links without exposing booking details", async () => {
    const { store, booking } = services();
    const created = await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");
    await booking.approve(record.id, "admin_local");
    record.expiresAt = new Date(Date.now() - 1).toISOString();

    let error: unknown;
    try {
      booking.publicStatusByToken(created.statusToken);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ status: 410, response: { code: "BOOKING_STATUS_EXPIRED" } });
    expect(record.status).toBe("APPROVED");
  });

  it("serializes concurrent approvals in memory mode", async () => {
    const { store, booking } = services();
    await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");

    const results = await Promise.allSettled([
      booking.approve(record.id, "admin_a"),
      booking.approve(record.id, "admin_b")
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(store.rentals.size).toBe(1);
  });

  it("queues pickup, return, and overdue reminders idempotently", async () => {
    const { store, booking } = services();
    await booking.create(request());
    const record = [...store.bookings.values()][0];
    if (!record) throw new Error("booking was not created");
    await booking.approve(record.id, "admin_local");
    const rental = [...store.rentals.values()][0];
    if (!rental) throw new Error("rental was not created");

    const tomorrow = addDays(todayDate(), 1);
    rental.plannedStart = tomorrow;
    rental.plannedEnd = tomorrow;
    expect(await booking.runScheduledNotifications()).toBe(2);
    expect(await booking.runScheduledNotifications()).toBe(0);
    expect([...store.emailDeliveries.values()].filter((delivery) => delivery.templateKey.endsWith("reminder")).map((delivery) => delivery.templateKey)).toEqual(expect.arrayContaining(["pickup_reminder", "return_reminder"]));

    rental.status = "OVERDUE";
    expect(await booking.runScheduledNotifications()).toBe(1);
    expect(await booking.runScheduledNotifications()).toBe(0);
    expect([...store.emailDeliveries.values()].some((delivery) => delivery.templateKey === "rental_overdue")).toBe(true);
  });
});
