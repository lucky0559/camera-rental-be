import { AuditService } from "../core/audit.service";
import { addDays, todayDate } from "../core/date";
import { InMemoryStore } from "../core/in-memory.store";
import { EquipmentService } from "../equipment/equipment.service";
import { AvailabilityService } from "./availability.service";

describe("AvailabilityService", () => {
  it("creates a manual block and reports a customer-safe reason", () => {
    const store = new InMemoryStore();
    const equipment = new EquipmentService();
    const availability = new AvailabilityService(store, equipment, new AuditService(store));
    const startDate = addDays(todayDate(), 10);
    availability.createBlock("equipment_sony_a7iv", { startDate, endDate: addDays(startDate, 1), type: "MAINTENANCE", reason: "Sensor cleaning" }, "admin_local");
    const result = availability.check({ equipmentIds: ["equipment_sony_a7iv"], startDate, endDate: addDays(startDate, 1) });
    expect(result.available).toBe(false);
    expect(result.data[0]?.reasons).toEqual(["MANUAL_BLOCK"]);
  });
});
