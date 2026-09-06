import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { BookingService } from "../booking/booking.service";

@Injectable()
export class NotificationScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationScheduler.name);
  private timer?: NodeJS.Timeout;

  constructor(private readonly bookingService: BookingService) {}

  onModuleInit(): void {
    if (process.env.NOTIFICATION_SCHEDULER_ENABLED === "false") return;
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
      const queued = await this.bookingService.runScheduledNotifications();
      if (queued > 0) this.logger.log(`Queued ${queued} scheduled notification(s).`);
    } catch (error) {
      this.logger.warn(`Scheduled notification run failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private intervalMs(): number {
    const configured = Number(process.env.NOTIFICATION_SCHEDULER_INTERVAL_MS ?? 60_000);
    return Number.isFinite(configured) && configured >= 1_000 ? Math.floor(configured) : 60_000;
  }
}
