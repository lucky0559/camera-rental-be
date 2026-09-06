import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AuthenticatedRequest } from "../auth/auth.service";
import { AdminAuthGuard } from "../auth/auth.guard";
import { PublicRateLimitGuard } from "../core/public-rate-limit.guard";
import { AvailabilityBlockDto, AvailabilityBlockUpdateDto, AvailabilityCheckDto } from "./availability.dto";
import { AvailabilityService } from "./availability.service";
import { PersistenceService } from "../persistence/persistence.service";

@ApiTags("availability")
@Controller()
export class AvailabilityController {
  constructor(private readonly availabilityService: AvailabilityService) {}

  @Post("availability/check")
  @UseGuards(PublicRateLimitGuard)
  @ApiOperation({ summary: "Check equipment availability for an inclusive date range" })
  check(@Body() input: AvailabilityCheckDto) {
    return { data: this.availabilityService.check(input) };
  }
}

@ApiTags("admin")
@Controller("admin/equipment")
@UseGuards(AdminAuthGuard)
export class AdminEquipmentAvailabilityController {
  constructor(private readonly availabilityService: AvailabilityService, @Optional() private readonly persistence?: PersistenceService) {}

  @Get(":id/blocks")
  listBlocks(@Param("id") equipmentId: string) {
    return { data: this.availabilityService.listBlocks(equipmentId) };
  }

  @Post(":id/blocks")
  async createBlock(@Param("id") equipmentId: string, @Body() input: AvailabilityBlockDto, @Req() request: AuthenticatedRequest) {
    let createdId: string | undefined;
    return this.runTransaction(async (transaction) => {
      const block = this.availabilityService.createBlock(equipmentId, input, request.admin?.userId ?? "admin_local");
      createdId = block.id;
      await this.persistence?.persistAvailabilityBlock(block, undefined, transaction);
      return { data: block };
    }, () => { if (createdId) this.availabilityService.discardBlock(createdId); });
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback?: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }
}

@ApiTags("admin")
@Controller("admin/availability-blocks")
@UseGuards(AdminAuthGuard)
export class AdminAvailabilityBlockController {
  constructor(private readonly availabilityService: AvailabilityService, @Optional() private readonly persistence?: PersistenceService) {}

  @Patch(":id")
  async update(@Param("id") id: string, @Body() input: AvailabilityBlockUpdateDto, @Req() request: AuthenticatedRequest) {
    const before = { ...this.availabilityService.blockById(id) };
    return this.runTransaction(async (transaction) => {
      const block = this.availabilityService.updateBlock(id, input, request.admin?.userId ?? "admin_local");
      await this.persistence?.persistAvailabilityBlock(block, input.version ?? before.version, transaction);
      return { data: block };
    }, () => this.availabilityService.restoreBlock(before));
  }

  @Delete(":id")
  async delete(@Param("id") id: string, @Req() request: AuthenticatedRequest): Promise<void> {
    const before = { ...this.availabilityService.blockById(id) };
    await this.runTransaction(async (transaction) => {
      this.availabilityService.deleteBlock(id, request.admin?.userId ?? "admin_local");
      await this.persistence?.deleteAvailabilityBlock(id, before.version, transaction);
    }, () => this.availabilityService.restoreBlock(before));
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback?: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }
}

@ApiTags("admin")
@Controller("admin/calendar")
@UseGuards(AdminAuthGuard)
export class AdminCalendarController {
  constructor(private readonly availabilityService: AvailabilityService) {}

  @Get()
  calendar(@Query("startDate") startDate: string, @Query("endDate") endDate: string, @Query("equipmentId") equipmentId?: string) {
    return { data: this.availabilityService.calendar(startDate, endDate, equipmentId) };
  }
}
