import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "../auth/auth.guard";
import { AuthenticatedRequest } from "../auth/auth.service";
import { IdempotencyService } from "../core/idempotency.service";
import { PublicRateLimitGuard } from "../core/public-rate-limit.guard";
import { CreateInquiryDto, UpdateInquiryDto } from "./inquiry.dto";
import { InquiryService } from "./inquiry.service";

@ApiTags("inquiries")
@Controller()
export class InquiryController {
  constructor(private readonly inquiryService: InquiryService, private readonly idempotency: IdempotencyService) {}

  @Post("inquiries")
  @UseGuards(PublicRateLimitGuard)
  @ApiOperation({ summary: "Create a contact inquiry" })
  async create(@Body() input: CreateInquiryDto, @Headers("idempotency-key") header?: string) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute("inquiry:create", key, input, async (transaction) => ({ statusCode: 201, response: { data: await this.inquiryService.create(input, transaction) } }));
    return result.response;
  }
}

@ApiTags("admin")
@Controller("admin/inquiries")
@UseGuards(AdminAuthGuard)
export class AdminInquiryController {
  constructor(private readonly inquiryService: InquiryService) {}

  @Get()
  list(@Query("status") status?: string, @Query("search") search?: string) {
    return this.inquiryService.list({ status, search });
  }

  @Get(":id")
  detail(@Param("id") id: string) {
    return { data: this.inquiryService.detail(id) };
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() input: UpdateInquiryDto, @Req() request: AuthenticatedRequest) {
    return { data: await this.inquiryService.update(id, input, request.admin?.userId ?? "admin_local") };
  }
}
