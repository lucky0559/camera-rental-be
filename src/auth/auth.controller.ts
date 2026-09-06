import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res, UseGuards, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ApiOperation, ApiTags } from "@nestjs/swagger";
import { Request, Response } from "express";
import { LoginDto } from "./auth.dto";
import { AdminAuthGuard } from "./auth.guard";
import { AuthService, SESSION_COOKIE } from "./auth.service";
import { PublicRateLimitGuard } from "../core/public-rate-limit.guard";
import { PersistenceService } from "../persistence/persistence.service";

@ApiTags("auth")
@Controller("auth")
export class AuthController {
  constructor(private readonly authService: AuthService, @Optional() private readonly persistence?: PersistenceService) {}

  @Post("login")
  @HttpCode(HttpStatus.OK)
  @UseGuards(PublicRateLimitGuard)
  @ApiOperation({ summary: "Authenticate an admin" })
  async login(@Body() input: LoginDto, @Res({ passthrough: true }) response: Response) {
    const result = this.authService.login(input.email, input.password);
    await this.persistSession(result.token, result.session, () => this.authService.forgetSession(result.token));
    this.setSessionCookie(response, result.token);
    return { data: { user: this.authService.user(result.session), csrfToken: result.csrfToken, expiresAt: result.session.expiresAt } };
  }

  @Post("refresh")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Rotate the current admin session" })
  async refresh(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const result = this.authService.refresh(request);
    await this.persistSessionRotation(result.token, result.session, result.revokedToken, result.revokedSession);
    this.setSessionCookie(response, result.token);
    return { data: { user: this.authService.user(result.session), csrfToken: result.csrfToken, expiresAt: result.session.expiresAt } };
  }

  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AdminAuthGuard)
  @ApiOperation({ summary: "Revoke the current admin session" })
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response): Promise<void> {
    const previous = this.authService.authenticate(request);
    const token = this.authService.revoke(request);
    if (token) {
      await this.runTransaction(async (transaction) => {
        await this.persistence?.revokeSession(token, transaction);
      }, () => this.authService.rememberSession(token, previous));
    }
    response.setHeader("Set-Cookie", this.clearSessionCookie());
  }

  @Get("me")
  @UseGuards(AdminAuthGuard)
  @ApiOperation({ summary: "Read the current admin identity" })
  me(@Req() request: Request) {
    const session = this.authService.authenticate(request);
    return { data: { user: this.authService.user(session) } };
  }

  private setSessionCookie(response: Response, token: string): void {
    const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
    response.setHeader("Set-Cookie", `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=28800${secure}`);
  }

  private clearSessionCookie(): string {
    return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
  }

  private async persistSession(token: string, session: Parameters<PersistenceService["persistSession"]>[1], rollback: () => void): Promise<void> {
    await this.runTransaction(async (transaction) => {
      await this.persistence?.persistSession(token, session, transaction);
    }, rollback);
  }

  private async persistSessionRotation(token: string, session: Parameters<PersistenceService["persistSession"]>[1], revokedToken?: string, revokedSession?: Parameters<AuthService["rememberSession"]>[1]): Promise<void> {
    await this.runTransaction(async (transaction) => {
      if (revokedToken) await this.persistence?.revokeSession(revokedToken, transaction);
      await this.persistence?.persistSession(token, session, transaction);
    }, () => {
      this.authService.forgetSession(token);
      if (revokedToken && revokedSession) this.authService.rememberSession(revokedToken, revokedSession);
    });
  }

  private async runTransaction<T>(task: (transaction?: Prisma.TransactionClient) => Promise<T>, rollback: () => void): Promise<T> {
    if (!this.persistence?.isEnabled()) return task();
    return this.persistence.withDomainTransaction(task, rollback);
  }
}
