import { Injectable, Optional } from "@nestjs/common";
import { PersistenceService } from "../persistence/persistence.service";

export interface LivenessResponse {
  status: "ok";
  service: string;
  timestamp: string;
}

export interface ReadinessResponse {
  status: "ready" | "not_ready";
  checks: { database: "configured" | "not_configured"; persistence: "memory" | "connected" | "unavailable" };
  timestamp: string;
}

@Injectable()
export class HealthService {
  constructor(@Optional() private readonly persistence?: PersistenceService) {}

  getLiveness(): LivenessResponse {
    return {
      status: "ok",
      service: "camera-rental-be",
      timestamp: new Date().toISOString()
    };
  }

  getReadiness(): ReadinessResponse {
    const databaseConfigured = Boolean(process.env.DATABASE_URL);
    const persistenceReady = this.persistence?.isReady() ?? true;
    const persistenceMode = this.persistence?.isEnabled() ? (persistenceReady ? "connected" : "unavailable") : "memory";
    return {
      status: databaseConfigured && persistenceReady ? "ready" : "not_ready",
      checks: { database: databaseConfigured ? "configured" : "not_configured", persistence: persistenceMode },
      timestamp: new Date().toISOString()
    };
  }
}
