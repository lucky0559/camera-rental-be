import { HealthService } from "./health.service";

describe("HealthService", () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }
  });

  it("reports liveness without requiring a database", () => {
    const result = new HealthService().getLiveness();
    expect(result.status).toBe("ok");
    expect(result.service).toBe("camera-rental-be");
    expect(Number.isNaN(Date.parse(result.timestamp))).toBe(false);
  });

  it("reports missing database configuration as not ready", () => {
    delete process.env.DATABASE_URL;
    expect(new HealthService().getReadiness()).toMatchObject({
      status: "not_ready",
      checks: { database: "not_configured" }
    });
  });

  it("reports readiness when database configuration exists", () => {
    process.env.DATABASE_URL = "postgresql://example";
    expect(new HealthService().getReadiness()).toMatchObject({
      status: "ready",
      checks: { database: "configured" }
    });
  });
});

