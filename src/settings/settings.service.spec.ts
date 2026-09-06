import { AuditService } from "../core/audit.service";
import { InMemoryStore } from "../core/in-memory.store";
import { SettingsService } from "./settings.service";

describe("SettingsService", () => {
  it("does not let undefined DTO fields erase existing settings", () => {
    const store = new InMemoryStore();
    const service = new SettingsService(store, new AuditService(store));

    const next = service.update({ senderName: "Studio Desk", version: 1 }, "admin_local");

    expect(next.senderName).toBe("Studio Desk");
    expect(next.businessTimezone).toBe("Asia/Manila");
    expect(next.contactEmail).toBe("hello@example.com");
    expect(next.version).toBe(2);
  });
});
