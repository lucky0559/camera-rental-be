import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { EquipmentModule } from "../equipment/equipment.module";
import { AvailabilityController, AdminAvailabilityBlockController, AdminCalendarController, AdminEquipmentAvailabilityController } from "./availability.controller";
import { AvailabilityService } from "./availability.service";

@Module({
  imports: [AuthModule, EquipmentModule],
  controllers: [AvailabilityController, AdminEquipmentAvailabilityController, AdminAvailabilityBlockController, AdminCalendarController],
  providers: [AvailabilityService],
  exports: [AvailabilityService]
})
export class AvailabilityModule {}
