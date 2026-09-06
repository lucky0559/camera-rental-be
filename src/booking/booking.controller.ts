import { Body, Controller, Get, Headers, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "../auth/auth.guard";
import { AuthenticatedRequest } from "../auth/auth.service";
import { IdempotencyService } from "../core/idempotency.service";
import { PublicRateLimitGuard } from "../core/public-rate-limit.guard";
import { BookingEstimateAdjustmentDto, CreateBookingRequestDto, RejectBookingDto, RentalActionDto } from "./booking.dto";
import { BookingService } from "./booking.service";

@ApiTags("booking")
@Controller()
export class BookingController {
  constructor(private readonly bookingService: BookingService, private readonly idempotency: IdempotencyService) {}

  @Post("booking-requests")
  @UseGuards(PublicRateLimitGuard)
  @ApiOperation({ summary: "Create a pending booking request" })
  async create(@Body() input: CreateBookingRequestDto, @Headers("idempotency-key") header?: string) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute("booking:create", key, input, async (transaction) => ({ statusCode: 201, response: { data: await this.bookingService.create(input, transaction) } }));
    return result.response;
  }

  @Get("booking-status/:token")
  @UseGuards(PublicRateLimitGuard)
  @ApiOperation({ summary: "Read the customer-safe status for a signed booking link" })
  status(@Param("token") token: string) {
    return { data: this.bookingService.publicStatusByToken(token) };
  }
}

@ApiTags("admin")
@Controller("admin")
@UseGuards(AdminAuthGuard)
export class AdminDashboardController {
  constructor(private readonly bookingService: BookingService) {}

  @Get()
  @ApiOperation({ summary: "Read the admin action queue" })
  dashboard() {
    return this.bookingService.dashboard();
  }
}

@ApiTags("admin")
@Controller("admin/booking-requests")
@UseGuards(AdminAuthGuard)
export class AdminBookingController {
  constructor(private readonly bookingService: BookingService, private readonly idempotency: IdempotencyService) {}

  @Get()
  list(@Query("status") status?: string, @Query("search") search?: string, @Query("startDate") startDate?: string, @Query("endDate") endDate?: string) {
    return this.bookingService.adminList({ status, search, startDate, endDate });
  }

  @Get(":id")
  detail(@Param("id") id: string) {
    return { data: this.bookingService.adminDetail(id) };
  }

  @Post(":id/approve")
  async approve(@Param("id") id: string, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`booking:${id}:approve`, key, {}, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.approve(id, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }

  @Post(":id/reject")
  async reject(@Param("id") id: string, @Body() input: RejectBookingDto, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`booking:${id}:reject`, key, input, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.reject(id, input, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }

  @Post(":id/cancel")
  async cancel(@Param("id") id: string, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`booking:${id}:cancel`, key, {}, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.cancel(id, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }

  @Patch(":id/estimate")
  async adjustEstimate(@Param("id") id: string, @Body() input: BookingEstimateAdjustmentDto, @Req() request: AuthenticatedRequest) {
    return { data: await this.bookingService.adjustEstimate(id, input, request.admin?.userId ?? "admin_local") };
  }
}

@ApiTags("admin")
@Controller("admin/rentals")
@UseGuards(AdminAuthGuard)
export class AdminRentalController {
  constructor(private readonly bookingService: BookingService, private readonly idempotency: IdempotencyService) {}

  @Get()
  list(@Query("status") status?: string, @Query("startDate") startDate?: string, @Query("endDate") endDate?: string) {
    return this.bookingService.listRentals({ status, startDate, endDate });
  }

  @Get(":id")
  detail(@Param("id") id: string) {
    return { data: this.bookingService.rentalDetail(id) };
  }

  @Post(":id/pickup")
  async pickup(@Param("id") id: string, @Body() input: RentalActionDto = {}, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`rental:${id}:pickup`, key, input, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.pickup(id, input, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }

  @Post(":id/return")
  async returnRental(@Param("id") id: string, @Body() input: RentalActionDto = {}, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`rental:${id}:return`, key, input, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.returnRental(id, input, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }

  @Post(":id/cancel")
  async cancel(@Param("id") id: string, @Headers("idempotency-key") header: string | undefined, @Req() request: AuthenticatedRequest) {
    const key = this.idempotency.requireKey(header);
    const result = await this.idempotency.execute(`rental:${id}:cancel`, key, {}, async (transaction) => ({ statusCode: 200, response: { data: await this.bookingService.cancelRental(id, request.admin?.userId ?? "admin_local", transaction) } }));
    return result.response;
  }
}
