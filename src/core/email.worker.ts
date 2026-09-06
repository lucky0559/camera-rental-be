import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { EmailService } from "./email.service";

@Injectable()
export class EmailWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(EmailWorker.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly emailService: EmailService) {}

  onModuleInit(): void {
    // A Prisma-backed API leaves delivery to the separately deployed worker unless
    // explicitly opted into an in-process worker; this prevents duplicate sends.
    if (process.env.EMAIL_WORKER_ENABLED === "false") return;
    if (process.env.PERSISTENCE_MODE === "prisma" && process.env.EMAIL_WORKER_ENABLED !== "true") return;
    const intervalMs = this.intervalMs();
    void this.runOnce();
    this.timer = setInterval(() => { void this.runOnce(); }, intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async runOnce(): Promise<void> {
    try {
      await this.emailService.processQueued();
    } catch (error) {
      this.logger.warn(`Email queue processing failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private intervalMs(): number {
    const configured = Number(process.env.EMAIL_WORKER_INTERVAL_MS ?? 1_000);
    return Number.isFinite(configured) && configured >= 250 ? Math.floor(configured) : 1_000;
  }
}
