# Camera Rental Backend Deployment Runbook

This runbook is for a direct production deployment of the API and the separately deployed notification worker. There is no required staging environment; use the preflight backup, one-instance rollout, controlled smoke data, and rollback steps below. It contains procedures, not credentials; keep secrets in the production secret manager.

For the fill-in production sequence, use [`PRODUCTION-LAUNCH-WORKSHEET.md`](PRODUCTION-LAUNCH-WORKSHEET.md). Provider setup is documented in [`PRODUCTION-PROVIDERS.md`](PRODUCTION-PROVIDERS.md). The AWS S3 examples are [`s3-cors.example.json`](s3-cors.example.json) and [`s3-app-policy.example.json`](s3-app-policy.example.json); the Cloudflare R2 CORS example is [`r2-cors.example.json`](r2-cors.example.json). Replace placeholders before applying any example.

## Required configuration

API and worker processes must use the same PostgreSQL `DATABASE_URL` and migration version.

- `PERSISTENCE_MODE=prisma`
- `DATABASE_URL` for the production database
- `ADMIN_PASSWORD_HASH` containing an `scrypt$...` verifier for the first admin only
- `FRONTEND_ORIGIN` restricted to the deployed frontend origin
- `EMAIL_PROVIDER=brevo`, `EMAIL_FROM`, and `BREVO_API_KEY` for production email (Resend remains supported as an alternative)
- `STORAGE_PROVIDER=s3`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, credentials, and `S3_PUBLIC_BASE_URL` for Cloudflare R2 (AWS S3 can omit `S3_ENDPOINT`)
- `EMAIL_WORKER_ENABLED=false` and `NOTIFICATION_SCHEDULER_ENABLED=false` on API instances when the worker deployment is enabled
- `WORKER_HEALTH_PORT` on the worker if the platform requires a dedicated health endpoint

Use `pnpm run auth:hash -- '<password>'` outside the deployment environment to generate the initial verifier. Never put the plaintext password in a checked-in file or log.
Run `pnpm run config:validate:production` after the platform injects secrets; it fails closed when the API would otherwise start with memory persistence, local storage, logging email, an insecure origin, or a non-scrypt bootstrap password.

## Direct production release sequence

1. Build and verify both repositories with frozen lockfiles; validate the generated frontend client against the backend OpenAPI file.
2. Provision the production database, R2 bucket/custom domain, Brevo domain, and secret-manager entries. Run `pnpm run config:validate:production` before deploying.
3. Take a production database backup and record its identifier before changing schema.
4. Deploy one backend instance with workers disabled, then run `pnpm run db:migrate:deploy` as a controlled release step. Do not run `prisma migrate dev` in production.
5. Check `GET /api/v1/health` and `GET /api/v1/health/ready`; verify the readiness payload reports `connected`.
6. Run a controlled production smoke flow using a designated internal test mailbox and synthetic/archivable equipment record: catalog, pricing, availability, booking, inquiry, admin approval, pickup, return, settings, availability-block create/update/delete, and queued outbox checks. Use fresh idempotency keys and record every request ID.
7. Start the worker deployment. Check `GET /health/worker` and confirm one scheduler/delivery cycle completes; a second worker should report a skipped cycle rather than duplicate delivery.
8. Validate one real Brevo delivery and one R2 presigned upload. Confirm the uploaded object is readable through the configured HTTPS custom domain, then remove the test object and archive/cancel the synthetic records through supported application flows.
9. Deploy the frontend with `NEXT_PUBLIC_API_URL` set to the production API origin, then monitor readiness, error rate, email failures, and storage failures during the initial traffic window.

## Observability and alerts

Every HTTP response includes `x-request-id`. The API emits one structured `http.request` completion event per request with request ID, method, route, status, and duration; query strings and bodies are intentionally excluded. `GET /api/v1/health/metrics` exposes the same request counters plus email and idempotency outcomes in Prometheus text format. Set `REQUEST_LOGGING=false` only for local noise reduction.

Page or alert on:

- readiness not ready for more than two consecutive checks;
- worker health degraded or no successful cycle within two worker intervals;
- HTTP 5xx rate, p95 latency, and repeated `AVAILABILITY_CONFLICT` spikes;
- queued/processing/failed email counts and claims past their lease;
- R2 presign failures, Brevo non-2xx responses, and database connection/serialization errors.

Use the request ID and booking/inquiry reference in incident searches. Redact bearer status tokens, cookies, password material, customer message bodies, and email payload HTML from logs.

## Backup and restore safeguard

1. Create a provider-native PostgreSQL snapshot or `pg_dump --format=custom` backup and record the timestamp and retention policy before the production migration.
2. Restore into a disposable isolated database with no production network access; this is a verification target, not a standing staging environment.
3. Apply migrations through the recorded release version and run Prisma validation.
4. Start the API in Prisma mode against the restored database; verify readiness, catalog loading, booking status redaction, and email outbox counts.
5. Run the allocation overlap and idempotency replay checks, then compare row counts and audit entries with the source backup.
6. Record restore duration, data-loss window, checksum/row-count evidence, and the operator who approved the drill.

## Rollback and failed release

- If application code is faulty but the schema is compatible, roll back the API and worker artifact while leaving migrations applied.
- If a migration fails, stop rollout, preserve the migration error and backup identifier, and use a forward-fix migration; do not edit an applied migration file.
- If a serialization or exclusion conflict is observed, treat it as a safe rejected mutation, inspect the request ID, and retry with a new request or idempotency key only after confirming the original state.
- If a worker is stuck, stop the worker process. Processing rows become reclaimable after `locked_until`; do not manually mark rows sent without provider evidence.
- If Brevo or R2 is unavailable, keep booking state available, allow the outbox to retry, and communicate degraded notification/media status to staff.

## Evidence to attach to a release

Record the commit IDs, migration list, backup identifier, readiness and worker responses, production smoke request IDs, email provider message ID, R2 object key, test/build output, and any known warnings. Local PostgreSQL readiness, durable replay, restart loading, reference allocation, cross-instance allocation contention, cross-instance optimistic conflicts for equipment/settings/availability blocks, image register/remove, and backup/restore have been smoke-tested; production provider delivery, production concurrency, and multi-worker checks must be recorded during the direct release.
