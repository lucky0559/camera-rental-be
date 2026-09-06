import { Controller, Get, Headers, Param, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "../auth/auth.guard";
import { AuthenticatedRequest } from "../auth/auth.service";
import { EmailService } from "../core/email.service";
import { IdempotencyService } from "../core/idempotency.service";

@ApiTags("admin")
@Controller("admin/email-deliveries")
@UseGuards(AdminAuthGuard)
export class NotificationsController {
  constructor(private readonly emailService: EmailService, private readonly idempotency: IdempotencyService) {}

  @Get()
  list(@Query("status") status?: string) {
    const data = this.emailService.list(status);
    return { data, meta: { count: data.length } };
  }

  @Post(":id/retry")
  @ApiOperation({ summary: "Retry a failed email delivery" })
  async retry(@Param("id") id: string, @Headers("idempotency-key") header: string | undefined, @Req() _request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`email:${id}:retry`, key, {}, async (transaction) => ({ statusCode: 200, response: { data: await this.emailService.retry(id, transaction) } }));
    return result.response;
  }
}
