import { createServer, Server } from "node:http";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { BookingService } from "./booking/booking.service";
import { EmailService } from "./core/email.service";
import { PersistenceService } from "./persistence/persistence.service";
import { loadDotEnv } from "./config/load-env";
import { assertProductionConfiguration } from "./config/production-config";

type WorkerState = {
  startedAt: string;
  lastRunAt?: string;
  lastRunQueued?: number;
  lastRunSent?: number;
  lastError?: string;
};

export async function runWorkerCycle(dependencies: { bookingService: BookingService; emailService: EmailService; persistence: PersistenceService }): Promise<{ queued: number; sent: number }> {
  const lease = await dependencies.persistence.withWorkerLease(async (transaction) => {
    const queued = await dependencies.bookingService.runScheduledNotifications(transaction);
    // Make scheduler-created outbox rows visible to the row-level claim query
    // while keeping the scheduler mutation and delivery state in one transaction.
    await dependencies.persistence.flush(transaction);
    const sent = await dependencies.emailService.processQueued(20, transaction);
    await dependencies.persistence.flush(transaction);
    return { queued, sent };
  });
  return lease.result ?? { queued: 0, sent: 0 };
}

function intervalMs(): number {
  const configured = Number(process.env.WORKER_INTERVAL_MS ?? 5_000);
  return Number.isFinite(configured) && configured >= 500 ? Math.floor(configured) : 5_000;
}

function runOnce(): boolean {
  return process.env.WORKER_RUN_ONCE === "true";
}

function startHealthServer(state: WorkerState): Server | undefined {
  const port = Number(process.env.WORKER_HEALTH_PORT ?? 0);
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  const host = process.env.WORKER_HEALTH_HOST ?? "127.0.0.1";
  const server = createServer((request, response) => {
    if (request.url !== "/health/worker") {
      response.statusCode = 404;
      response.end();
      return;
    }
    const payload = { status: state.lastError ? "degraded" : state.lastRunAt ? "ok" : "starting", ...state };
    response.statusCode = state.lastError ? 503 : 200;
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(payload));
  });
  server.listen(port, host);
  return server;
}

async function bootstrap(): Promise<void> {
  loadDotEnv();
  if (process.env.NODE_ENV === "production") assertProductionConfiguration();
  // The API process can disable its lifecycle workers while this process owns the schedule.
  process.env.EMAIL_WORKER_ENABLED = "false";
  process.env.NOTIFICATION_SCHEDULER_ENABLED = "false";
  const context = await NestFactory.createApplicationContext(AppModule, { bufferLogs: true });
  const state: WorkerState = { startedAt: new Date().toISOString() };
  const healthServer = startHealthServer(state);
  const dependencies = {
    bookingService: context.get(BookingService),
    emailService: context.get(EmailService),
    persistence: context.get(PersistenceService)
  };
  let stopping = false;
  let timer: NodeJS.Timeout | undefined;

  const stop = async (exitCode = 0): Promise<void> => {
    if (stopping) return;
    stopping = true;
    if (timer) clearInterval(timer);
    await context.close();
    await new Promise<void>((resolve) => healthServer?.close(() => resolve()) ?? resolve());
    process.exitCode = exitCode;
  };

  const run = async (): Promise<void> => {
    try {
      const result = await runWorkerCycle(dependencies);
      state.lastRunAt = new Date().toISOString();
      state.lastRunQueued = result.queued;
      state.lastRunSent = result.sent;
      delete state.lastError;
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error);
      if (runOnce()) await stop(1);
    }
  };

  process.once("SIGTERM", () => { void stop(); });
  process.once("SIGINT", () => { void stop(); });
  await run();
  if (runOnce()) {
    await stop(state.lastError ? 1 : 0);
    return;
  }
  timer = setInterval(() => { if (!stopping) void run(); }, intervalMs());
  timer.unref();
}

if (require.main === module) void bootstrap();
