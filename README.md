# Camera Rental Backend

NestJS REST API for the camera-rental application.

## Local setup

Install Node.js 20.9+ and pnpm 9+, then run:

```bash
cp .env.example .env
pnpm install
pnpm run db:generate
pnpm run typecheck
pnpm run build
pnpm test
```

Run the API with:

```bash
pnpm run start:dev
```

For a local database-backed run, start the development-only PostgreSQL service from [`docker-compose.yml`](docker-compose.yml) and follow [`prisma/LOCAL-POSTGRES.md`](prisma/LOCAL-POSTGRES.md). The default memory mode does not require Docker. Production operators should use [`ops/DEPLOYMENT-RUNBOOK.md`](ops/DEPLOYMENT-RUNBOOK.md), [`ops/PRODUCTION-PROVIDERS.md`](ops/PRODUCTION-PROVIDERS.md), and [`ops/PRODUCTION-LAUNCH-WORKSHEET.md`](ops/PRODUCTION-LAUNCH-WORKSHEET.md) for provider setup, release, backup, rollback, and alert evidence.

Endpoints available in the runnable vertical slice:

- `GET /api/v1/health` — process liveness.
- `GET /api/v1/health/ready` — dependency readiness; returns `503` until `DATABASE_URL` is configured.
- `GET /api/v1/health/metrics` — Prometheus-compatible request, email, and idempotency counters for internal monitoring.
- `GET /health/worker` — worker-process health when `WORKER_HEALTH_PORT` is configured; reports the last successful scheduler/delivery cycle.
- `GET /api/v1/equipment` and `GET /api/v1/equipment/:slug` — public catalog.
- `POST /api/v1/estimates` and `POST /api/v1/availability/check` — server-calculated pricing and date checks.
- `POST /api/v1/booking-requests` and `GET /api/v1/booking-status/:token` — request-based booking and signed status links; invalid tokens return `404`, while expired tokens return `410 BOOKING_STATUS_EXPIRED` without booking details.
- `POST /api/v1/inquiries` and `GET /api/v1/public-settings` — contact and public policy settings.
- `/api/v1/auth/*`, `/api/v1/admin/*` — protected admin sessions, managed admin-user access/rotation, inventory, blocks/calendar, bookings/rentals, inquiries, settings, and email delivery retry.
- `POST /api/v1/admin/equipment/:id/images/presign` — constrained JPEG/PNG/WebP uploads through the configured object-storage provider. `STORAGE_PROVIDER=local` returns a protected local upload URL and serves `/api/v1/media/:key`; `STORAGE_PROVIDER=cloudinary` returns signed browser POST fields and a Cloudinary upload URL. Legacy `s3` support remains available for migrations but is not accepted by production validation.
- `GET /docs` — generated Swagger UI.

The default `PERSISTENCE_MODE=memory` uses an explicit in-memory store so the full request-to-return flow can be tested without infrastructure. Set `PERSISTENCE_MODE=prisma` with a reachable `DATABASE_URL` to load and persist the same domain records through Prisma. Booking, rental, inquiry, equipment, availability-block, settings, managed-admin, session, outbox, and idempotency mutations use explicit transaction-scoped repositories; the HTTP interceptor retains append-only compatibility only for queued email and audit rows, never for mutable domain snapshots. Equipment, blocks, and settings use optimistic version checks, and availability blocks have a PostgreSQL exclusion constraint in `20260906000000_availability_block_exclusion`. Apply the checked-in migrations before launch and follow [`prisma/ROLLBACK.md`](prisma/ROLLBACK.md) for backup, exclusion-constraint preflight, outbox/idempotency-claim recovery, and forward-fix guidance. Generate an `scrypt$...` verifier with the repository auth-hash script; the legacy SHA-256 form remains for migration only. In Prisma mode, admin identities are loaded from the `users` table at startup and are not overwritten by bootstrap environment values after creation; `/api/v1/admin/users` manages email, status, and password rotation, revoking affected sessions. Approval claims the pending request and writes one active `rental_allocations` row per item in a serializable transaction; PostgreSQL overlap error `23P01` is returned as `AVAILABILITY_CONFLICT`. Booking/inquiry creation and booking decisions call the outbox repository through the same domain transaction; only the initial request email carries the opaque status token, while later decision emails instruct customers to reuse that original private link. Worker claims use `FOR UPDATE SKIP LOCKED` and an expiring lease, while provider outcomes use lease-aware updates. Run the worker as a separate process with `PERSISTENCE_MODE=prisma`; it owns reminder scheduling and email delivery while the API sets `EMAIL_WORKER_ENABLED=false` and `NOTIFICATION_SCHEDULER_ENABLED=false`. Worker cycles acquire a PostgreSQL advisory lease, so concurrent worker processes skip rather than double-deliver; the API's in-process email worker is disabled by default in Prisma mode unless `EMAIL_WORKER_ENABLED=true` is explicitly set. Set `WORKER_HEALTH_PORT` to expose `/health/worker`; the one-shot worker mode is useful for controlled jobs and smoke tests. Local PostgreSQL readiness, durable replay, restart loading, reference allocation, transaction rollback, and cross-instance equipment/settings/block conflicts are verified. Production storage/email provider validation and backup/restore against a disposable isolated database still require environment credentials and operator evidence. Email defaults to the logging provider; set `EMAIL_PROVIDER=resend`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, and `RESEND_API_KEY` to use Resend (Brevo remains supported with its existing variables). Image uploads use the local filesystem in development or signed Cloudinary browser POSTs in production; configure the storage variables in `.env.example` and never use the local filesystem for production containers.
