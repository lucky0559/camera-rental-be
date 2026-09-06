import { Global, Module } from "@nestjs/common";
import { PrismaClient } from "@prisma/client";
import { AuditService } from "./audit.service";
import { BrevoEmailProvider, EMAIL_PROVIDER, EmailProvider, LoggingEmailProvider, ResendEmailProvider } from "./email.service";
import { IdempotencyService } from "./idempotency.service";
import { InMemoryStore } from "./in-memory.store";
import { MetricsService } from "./metrics.service";
import { PRISMA_CLIENT } from "./prisma-client.token";
import { PublicRateLimitGuard } from "./public-rate-limit.guard";

@Global()
@Module({
  providers: [InMemoryStore, MetricsService, {
    provide: PRISMA_CLIENT,
    useFactory: (): PrismaClient | null => process.env.PERSISTENCE_MODE === "prisma" && process.env.DATABASE_URL ? new PrismaClient() : null
  }, IdempotencyService, AuditService, LoggingEmailProvider, ResendEmailProvider, BrevoEmailProvider, { provide: EMAIL_PROVIDER, useFactory: (logging: LoggingEmailProvider, resend: ResendEmailProvider, brevo: BrevoEmailProvider) => selectEmailProvider(process.env.EMAIL_PROVIDER, { logging, resend, brevo }), inject: [LoggingEmailProvider, ResendEmailProvider, BrevoEmailProvider] }, PublicRateLimitGuard],
  exports: [InMemoryStore, MetricsService, IdempotencyService, AuditService, EMAIL_PROVIDER, LoggingEmailProvider, ResendEmailProvider, BrevoEmailProvider, PublicRateLimitGuard, PRISMA_CLIENT]
})
export class CoreModule {}

export function selectEmailProvider(providerName: string | undefined, providers: { logging: EmailProvider; resend: EmailProvider; brevo: EmailProvider }): EmailProvider {
  const provider = (providerName ?? "log").trim().toLowerCase();
  if (provider === "resend") return providers.resend;
  if (provider === "brevo") return providers.brevo;
  if (provider === "log") return providers.logging;
  throw new Error(`Unsupported EMAIL_PROVIDER: ${provider}`);
}
