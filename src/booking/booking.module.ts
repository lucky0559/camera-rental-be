import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AvailabilityModule } from "../availability/availability.module";
import { EquipmentModule } from "../equipment/equipment.module";
import { AdminBookingController, AdminDashboardController, AdminRentalController, BookingController } from "./booking.controller";
import { BookingService } from "./booking.service";

@Module({
  imports: [AuthModule, AvailabilityModule, EquipmentModule],
  controllers: [BookingController, AdminDashboardController, AdminBookingController, AdminRentalController],
  providers: [BookingService],
  exports: [BookingService]
})
export class BookingModule {}
