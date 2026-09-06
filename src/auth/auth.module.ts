import { Module } from "@nestjs/common";
import { AuthController } from "./auth.controller";
import { AdminAuthGuard } from "./auth.guard";
import { AuthService } from "./auth.service";
import { AdminUsersController } from "./admin-users.controller";

@Module({
  controllers: [AuthController, AdminUsersController],
  providers: [AuthService, AdminAuthGuard],
  exports: [AuthService, AdminAuthGuard]
})
export class AuthModule {}
