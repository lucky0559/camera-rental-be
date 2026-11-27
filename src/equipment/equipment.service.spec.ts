import { EquipmentService } from "./equipment.service";

describe("EquipmentService", () => {
  it("filters the active catalog", () => {
    const result = new EquipmentService().list({ category: "camera", search: "sony" });
    expect(result).toHaveLength(1);
    expect(result[0]?.slug).toBe("sony-a7-iv");
  });

  it("calculates inclusive rental days and minor-unit totals", () => {
    const result = new EquipmentService().estimate(
      ["equipment_sony_a7iv"],
      "2026-09-10",
      "2026-09-12"
    );
    expect(result.chargeableDays).toBe(3);
    expect(result.subtotalMinor).toBe(1_350_000);
  });

  it("rejects a reversed date range", () => {
    expect(() => new EquipmentService().estimate(
      ["equipment_sony_a7iv"],
      "2026-09-12",
      "2026-09-10"
    )).toThrow("endDate must be on or after startDate");
  });

  it("only registers storage keys issued for image uploads", () => {
    expect(() => new EquipmentService().addImage("equipment_sony_a7iv", {
      storageKey: "other-bucket/private.jpg",
      altText: "Unexpected image"
    })).toThrow("Images must use a key returned by the presign endpoint.");
  });

  it("accepts extensionless Cloudinary public IDs bound to the equipment", () => {
    const image = new EquipmentService().addImage("equipment_sony_a7iv", {
      storageKey: "equipment/equipment_sony_a7iv/123e4567-e89b-12d3-a456-426614174000",
      altText: "Sony A7 IV front view"
    });
    expect(image.storageKey).not.toContain(".jpg");
  });

  it("rejects a valid-looking key issued for another equipment item", () => {
    expect(() => new EquipmentService().addImage("equipment_sony_a7iv", {
      storageKey: "equipment/equipment_fujifilm_xh2s/123e4567-e89b-12d3-a456-426614174000",
      altText: "Wrong equipment"
    })).toThrow("Images must use a key returned by the presign endpoint.");
  });
});
