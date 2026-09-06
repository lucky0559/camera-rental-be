import { Injectable } from "@nestjs/common";
import { InMemoryStore } from "./in-memory.store";

@Injectable()
export class AuditService {
  constructor(private readonly store: InMemoryStore) {}

  record(input: {
    action: string;
    entityType: string;
    entityId: string;
    actorId?: string;
    before?: unknown;
    after?: unknown;
    requestId?: string;
  }): void {
    this.store.auditLogs.unshift({
      id: this.store.id("audit"),
      createdAt: this.store.now(),
      ...input
    });
  }

  list(entityType?: string, entityId?: string) {
    return this.store.auditLogs.filter((item) => (!entityType || item.entityType === entityType) && (!entityId || item.entityId === entityId));
  }
}
