import { ConflictException, Injectable } from "@nestjs/common";
import { AuditService } from "../core/audit.service";
import { InMemoryStore, SettingsRecord } from "../core/in-memory.store";
import { UpdateSettingsDto } from "./settings.dto";

@Injectable()
export class SettingsService {
  constructor(private readonly store: InMemoryStore, private readonly auditService: AuditService) {}

  publicSettings() {
    const { version: _version, ...settings } = this.store.settings;
    return settings;
  }

  adminSettings(): SettingsRecord {
    return { ...this.store.settings };
  }

  /** Restores the in-memory aggregate when its database transaction is rolled back. */
  restore(settings: SettingsRecord): void {
    this.store.settings = { ...settings };
  }

  update(input: UpdateSettingsDto, actorId: string): SettingsRecord {
    const current = this.store.settings;
    if (input.version !== undefined && input.version !== current.version) {
      throw new ConflictException({ code: "VERSION_CONFLICT", message: "Settings changed; refresh before saving." });
    }
    const changes = Object.fromEntries(Object.entries(input).filter(([key, value]) => key !== "version" && value !== undefined));
    const next = {
      ...current,
      ...changes,
      version: current.version + 1
    };
    if (next.minRentalDays > next.maxAdvanceDays) {
      throw new ConflictException({ code: "SETTINGS_INVALID", message: "Minimum rental days cannot exceed the booking window." });
    }
    const before = { ...current };
    this.store.settings = next;
    this.auditService.record({ action: "settings.updated", entityType: "settings", entityId: "global", actorId, before, after: next });
    return { ...next };
  }
}
