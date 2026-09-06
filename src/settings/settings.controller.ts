import { Body, Controller, Get, Patch, Req, UseGuards, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminAuthGuard } from "../auth/auth.guard";
import { AuthenticatedRequest } from "../auth/auth.service";
import { UpdateSettingsDto } from "./settings.dto";
import { SettingsService } from "./settings.service";
import { PersistenceService } from "../persistence/persistence.service";

@ApiTags("settings")
@Controller()
export class PublicSettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get("public-settings")
  @ApiOperation({ summary: "Read public booking and contact settings" })
  getPublic() {
    return { data: this.settingsService.publicSettings() };
  }
}

@ApiTags("admin")
@Controller("admin/settings")
@UseGuards(AdminAuthGuard)
export class AdminSettingsController {
  constructor(private readonly settingsService: SettingsService, @Optional() private readonly persistence?: PersistenceService) {}

  @Get()
  get() {
    return { data: this.settingsService.adminSettings() };
  }

  @Patch()
  async update(@Body() input: UpdateSettingsDto, @Req() request: AuthenticatedRequest) {
    const before = this.settingsService.adminSettings();
    return this.runTransaction(async (transaction) => {
      const settings = this.settingsService.update(input, request.admin?.userId ?? "admin_local");
      await this.persistence?.persistSettings(settings, before.version, transaction);
      return { data: settings };
    }, () => this.settingsService.restore(before));
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }
}
