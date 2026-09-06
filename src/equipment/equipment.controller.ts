import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseGuards, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "../auth/auth.guard";
import { AuthenticatedRequest } from "../auth/auth.service";
import { AuditService } from "../core/audit.service";
import { EquipmentUpdateDto, EquipmentWriteDto, PresignImageDto, RegisterImageDto } from "./dto/equipment.dto";
import { EstimateDto } from "./dto/estimate.dto";
import { EquipmentService } from "./equipment.service";
import { PersistenceService } from "../persistence/persistence.service";

@ApiTags("equipment")
@Controller()
export class EquipmentController {
  constructor(private readonly equipmentService: EquipmentService) {}

  @Get("equipment")
  @ApiOperation({ summary: "List published active equipment" })
  list(@Query("category") category?: string, @Query("search") search?: string, @Query("featured") featured?: string) {
    const data = this.equipmentService.list({ category, search, featured: featured === undefined ? undefined : featured === "true" });
    return { data, meta: { count: data.length } };
  }

  @Get("equipment/:slug")
  @ApiOperation({ summary: "Read one published equipment item" })
  getBySlug(@Param("slug") slug: string) {
    return { data: this.equipmentService.findBySlug(slug) };
  }

  @Post("estimates")
  @ApiOperation({ summary: "Calculate a server-authoritative rental estimate" })
  calculateEstimate(@Body() input: EstimateDto) {
    return { data: this.equipmentService.estimate(input.equipmentIds, input.startDate, input.endDate) };
  }
}

@ApiTags("admin")
@Controller("admin/equipment")
@UseGuards(AdminAuthGuard)
export class AdminEquipmentController {
  constructor(private readonly equipmentService: EquipmentService, private readonly auditService: AuditService, @Optional() private readonly persistence?: PersistenceService) {}

  @Get()
  list(@Query("status") status?: "DRAFT" | "ACTIVE" | "MAINTENANCE" | "RETIRED", @Query("search") search?: string) {
    const data = this.equipmentService.adminList({ status, search });
    return { data, meta: { count: data.length } };
  }

  @Post()
  async create(@Body() input: EquipmentWriteDto, @Req() request: AuthenticatedRequest) {
    const before = this.equipmentService.snapshotForPersistence();
    return this.runTransaction(async (transaction) => {
      const item = this.equipmentService.create(this.toWriteInput(input) as Parameters<EquipmentService["create"]>[0]);
      await this.persistence?.persistEquipment(item, this.equipmentService.imagesFor(item.id), undefined, transaction);
      this.auditService.record({ action: "equipment.created", entityType: "equipment", entityId: item.id, actorId: request.admin?.userId, after: item });
      return { data: item };
    }, () => this.equipmentService.restoreFromPersistence(before.equipment, before.images));
  }

  @Get(":id")
  get(@Param("id") id: string) {
    return { data: { ...this.equipmentService.findById(id), images: this.equipmentService.imagesFor(id) } };
  }

  @Patch(":id")
  async update(@Param("id") id: string, @Body() input: EquipmentUpdateDto, @Req() request: AuthenticatedRequest) {
    const before = { ...this.equipmentService.findById(id) };
    const snapshot = this.equipmentService.snapshotForPersistence();
    const { version, ...fields } = input;
    return this.runTransaction(async (transaction) => {
      const item = this.equipmentService.update(id, this.toWriteInput(fields), version);
      await this.persistence?.persistEquipment(item, this.equipmentService.imagesFor(id), version, transaction);
      this.auditService.record({ action: "equipment.updated", entityType: "equipment", entityId: id, actorId: request.admin?.userId, before, after: item });
      return { data: item };
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  @Post(":id/publish")
  async publish(@Param("id") id: string, @Body() input: { version?: number } = {}, @Req() request: AuthenticatedRequest) {
    const snapshot = this.equipmentService.snapshotForPersistence();
    return this.runTransaction(async (transaction) => {
      const item = this.equipmentService.publish(id, input.version);
      await this.persistence?.persistEquipment(item, this.equipmentService.imagesFor(id), input.version, transaction);
      this.auditService.record({ action: "equipment.published", entityType: "equipment", entityId: id, actorId: request.admin?.userId, after: item });
      return { data: item };
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  @Post(":id/unpublish")
  async unpublish(@Param("id") id: string, @Body() input: { version?: number } = {}, @Req() request: AuthenticatedRequest) {
    const snapshot = this.equipmentService.snapshotForPersistence();
    return this.runTransaction(async (transaction) => {
      const item = this.equipmentService.unpublish(id, input.version);
      await this.persistence?.persistEquipment(item, this.equipmentService.imagesFor(id), input.version, transaction);
      this.auditService.record({ action: "equipment.unpublished", entityType: "equipment", entityId: id, actorId: request.admin?.userId, after: item });
      return { data: item };
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  @Post(":id/archive")
  async archive(@Param("id") id: string, @Body() input: { version?: number } = {}, @Req() request: AuthenticatedRequest) {
    const snapshot = this.equipmentService.snapshotForPersistence();
    return this.runTransaction(async (transaction) => {
      const item = this.equipmentService.archive(id, input.version);
      await this.persistence?.persistEquipment(item, this.equipmentService.imagesFor(id), input.version, transaction);
      this.auditService.record({ action: "equipment.archived", entityType: "equipment", entityId: id, actorId: request.admin?.userId, after: item });
      return { data: item };
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  @Post(":id/images/presign")
  async presign(@Param("id") id: string, @Body() input: PresignImageDto) {
    return { data: await this.equipmentService.presignImage(id, input.contentType) };
  }

  @Post(":id/images")
  async registerImage(@Param("id") id: string, @Body() input: RegisterImageDto, @Req() request: AuthenticatedRequest) {
    const snapshot = this.equipmentService.snapshotForPersistence();
    const before = { ...this.equipmentService.findById(id) };
    return this.runTransaction(async (transaction) => {
      const image = this.equipmentService.addImage(id, input);
      await this.persistence?.persistEquipment(this.equipmentService.findById(id), this.equipmentService.imagesFor(id), before.version, transaction);
      this.auditService.record({ action: "equipment.image_added", entityType: "equipment", entityId: id, actorId: request.admin?.userId, after: image });
      return { data: image };
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  @Delete(":id/images/:imageId")
  async removeImage(@Param("id") id: string, @Param("imageId") imageId: string, @Req() request: AuthenticatedRequest): Promise<void> {
    const snapshot = this.equipmentService.snapshotForPersistence();
    const before = { ...this.equipmentService.findById(id) };
    await this.runTransaction(async (transaction) => {
      await this.equipmentService.removeImage(id, imageId);
      await this.persistence?.persistEquipment(this.equipmentService.findById(id), this.equipmentService.imagesFor(id), before.version, transaction);
      this.auditService.record({ action: "equipment.image_removed", entityType: "equipment", entityId: id, actorId: request.admin?.userId, after: { imageId } });
    }, () => this.equipmentService.restoreFromPersistence(snapshot.equipment, snapshot.images));
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }

  private toWriteInput(input: EquipmentWriteDto | Partial<EquipmentWriteDto>) {
    const { specifications, ...fields } = input;
    return {
      ...fields,
      ...(specifications ? { specifications: Object.fromEntries(specifications.map((item) => [item.key, item.value])) } : {})
    };
  }
}
