import { Body, Controller, Get, Param, Patch, Post, Req, UseGuards, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "./auth.guard";
import { CreateAdminUserDto, UpdateAdminUserDto } from "./auth.dto";
import { AuthenticatedRequest, AuthService } from "./auth.service";
import { PersistenceService } from "../persistence/persistence.service";

@ApiTags("admin")
@Controller("admin/users")
@UseGuards(AdminAuthGuard)
export class AdminUsersController {
  constructor(private readonly authService: AuthService, @Optional() private readonly persistence?: PersistenceService) {}

  @Get()
  @ApiOperation({ summary: "List managed admin users without password fields" })
  list() {
    return { data: this.authService.listAdminUsers() };
  }

  @Post()
  @ApiOperation({ summary: "Create a managed admin user" })
  async create(@Body() input: CreateAdminUserDto, @Req() request: AuthenticatedRequest) {
    let createdId: string | undefined;
    return this.runTransaction(async (transaction) => {
      const user = this.authService.createAdminUser(input, request.admin?.userId ?? "admin_local");
      createdId = user.id;
      const identity = this.authService.adminIdentityRecord(user.id);
      if (!identity) throw new Error("Created admin identity was not found in memory.");
      await this.persistence?.persistAdminIdentity(identity, false, transaction);
      return { data: user };
    }, () => { if (createdId) this.authService.restoreAdminIdentity(createdId); });
  }

  @Patch(":id")
  @ApiOperation({ summary: "Update an admin email, status, or password" })
  async update(@Param("id") id: string, @Body() input: UpdateAdminUserDto, @Req() request: AuthenticatedRequest) {
    const before = this.authService.adminIdentityRecord(id);
    const sessions = this.authService.snapshotSessions();
    return this.runTransaction(async (transaction) => {
      const user = this.authService.updateAdminUser(id, input, request.admin?.userId ?? "admin_local");
      const identity = this.authService.adminIdentityRecord(id);
      if (!identity) throw new Error("Updated admin identity was not found in memory.");
      const revokeSessions = input.password !== undefined || input.status === "SUSPENDED";
      await this.persistence?.persistAdminIdentity(identity, revokeSessions, transaction);
      return { data: user };
    }, () => {
      this.authService.restoreAdminIdentity(id, before);
      this.authService.restoreSessions(sessions);
    });
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }
}
