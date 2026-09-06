-- Make queued email delivery durable across worker processes.
ALTER TYPE "EmailDeliveryStatus" ADD VALUE IF NOT EXISTS 'PROCESSING';

ALTER TABLE "email_deliveries"
  ADD COLUMN "locked_by" TEXT,
  ADD COLUMN "locked_until" TIMESTAMP(3);

DROP INDEX IF EXISTS "email_deliveries_status_created_at_idx";
CREATE INDEX "email_deliveries_status_next_attempt_at_created_at_idx"
  ON "email_deliveries"("status", "next_attempt_at", "created_at");
CREATE INDEX "email_deliveries_locked_until_idx"
  ON "email_deliveries"("locked_until");
