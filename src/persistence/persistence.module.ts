import { Global, Module } from "@nestjs/common";
import { APP_INTERCEPTOR } from "@nestjs/core";
import { CoreModule } from "../core/core.module";
import { EmailService } from "../core/email.service";
import { EmailWorker } from "../core/email.worker";
import { EquipmentModule } from "../equipment/equipment.module";
import { PersistenceInterceptor } from "./persistence.interceptor";
import { PersistenceService } from "./persistence.service";

@Global()
@Module({
  imports: [CoreModule, EquipmentModule],
  providers: [
    PersistenceService,
    EmailService,
    EmailWorker,
    { provide: APP_INTERCEPTOR, useClass: PersistenceInterceptor }
  ],
  exports: [PersistenceService, EmailService]
})
export class PersistenceModule {}
