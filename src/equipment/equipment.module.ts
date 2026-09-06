import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AdminEquipmentController, EquipmentController } from "./equipment.controller";
import { EquipmentService } from "./equipment.service";
import { StorageModule } from "../storage/storage.module";

@Module({
  imports: [AuthModule, StorageModule],
  controllers: [EquipmentController, AdminEquipmentController],
  providers: [EquipmentService],
  exports: [EquipmentService]
})
export class EquipmentModule {}
