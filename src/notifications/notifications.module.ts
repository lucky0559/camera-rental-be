import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { BookingModule } from "../booking/booking.module";
import { NotificationsController } from "./notifications.controller";
import { NotificationScheduler } from "./notification.scheduler";

@Module({
  imports: [AuthModule, BookingModule],
  controllers: [NotificationsController],
  providers: [NotificationScheduler]
})
export class NotificationsModule {}
