import { Module } from "@nestjs/common";
import { AuthModule } from "../auth/auth.module";
import { AdminInquiryController, InquiryController } from "./inquiry.controller";
import { InquiryService } from "./inquiry.service";

@Module({
  imports: [AuthModule],
  controllers: [InquiryController, AdminInquiryController],
  providers: [InquiryService],
  exports: [InquiryService]
})
export class InquiryModule {}
