import { MiddlewareConsumer, Module, NestModule, RequestMethod } from "@nestjs/common";
import { AppController } from "./app.controller";
import { AuthModule } from "./auth/auth.module";
import { AvailabilityModule } from "./availability/availability.module";
import { BookingModule } from "./booking/booking.module";
import { HttpExceptionFilter } from "./common/http-exception.filter";
import { CoreModule } from "./core/core.module";
import { RequestIdMiddleware } from "./common/request-id.middleware";
import { RequestLoggingMiddleware } from "./common/request-logging.middleware";
import { EquipmentModule } from "./equipment/equipment.module";
import { HealthModule } from "./health/health.module";
import { InquiryModule } from "./inquiry/inquiry.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { SettingsModule } from "./settings/settings.module";
import { PersistenceModule } from "./persistence/persistence.module";
import { StorageModule } from "./storage/storage.module";

@Module({
  imports: [CoreModule, StorageModule, HealthModule, AuthModule, EquipmentModule, AvailabilityModule, BookingModule, InquiryModule, NotificationsModule, SettingsModule, PersistenceModule],
  controllers: [AppController],
  providers: [HttpExceptionFilter]
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestIdMiddleware).forRoutes({ path: "*path", method: RequestMethod.ALL });
    consumer.apply(RequestLoggingMiddleware).forRoutes({ path: "*path", method: RequestMethod.ALL });
  }
}
