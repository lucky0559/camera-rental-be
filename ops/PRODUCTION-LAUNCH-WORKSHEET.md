# Camera Rental direct-production launch worksheet

Use this worksheet for the first real production deployment. There is no standing staging environment in this release path. It contains placeholders only; put secrets in the production hosting provider's secret manager, never in `.env`, Git, or chat. For provider setup details, use [`PRODUCTION-PROVIDERS.md`](PRODUCTION-PROVIDERS.md).

## 1. Values to decide

| Value | Production value | Where it goes |
|---|---|---|
| Frontend origin | `https://www.example.com` | `FRONTEND_ORIGIN`, frontend hosting env |
| API origin | `https://api.example.com` | `API_PUBLIC_ORIGIN`, backend hosting env |
| Database URL | Managed Postgres TLS URL | `DATABASE_URL` secret |
| R2 S3 endpoint | `https://ACCOUNT_ID.r2.cloudflarestorage.com` | `S3_ENDPOINT` |
| R2 region | `auto` | `S3_REGION` |
| R2 bucket | `camera-rental-prod-ACCOUNT` | `S3_BUCKET` |
| Public media base | R2 custom HTTPS domain | `S3_PUBLIC_BASE_URL` |
| Brevo sending domain | `mail.example.com` | authenticated DNS + `EMAIL_FROM` |
| Admin bootstrap verifier | generated `scrypt$...` value | `ADMIN_PASSWORD_HASH` secret |

## 2. Production Cloudflare R2 setup

Use one production R2 bucket for this release. Keep API credentials limited to that bucket and expose only intended equipment images through an R2 custom HTTPS domain. Do not use the `r2.dev` development URL for production.

1. Create the bucket in the Cloudflare R2 dashboard and note the Account ID.
2. Create an R2 API token with Object Read & Write scoped only to this bucket; store the Access Key ID and Secret Access Key in the production secret manager.
3. Connect a custom domain such as `media.example.com` under the bucket's Settings; set `S3_PUBLIC_BASE_URL` to that domain.
4. Apply `ops/r2-cors.example.json` in the bucket's CORS Policy JSON editor after replacing its example origin with the exact production frontend origin(s).
5. Configure lifecycle rules for abandoned uploads and old objects according to the retention policy.

The frontend upload flow sends a browser `PUT` with `Content-Type`, so the R2 CORS rule must allow the exact production origin and that header. The API registers the object only after the upload succeeds.

## 3. Production Brevo setup

1. Add a dedicated production sending subdomain, such as `mail.example.com`, to Brevo.
2. Add every Brevo code, DKIM, and DMARC record shown by Brevo and wait for the domain to become authenticated.
3. Create a Brevo API key; copy it once into the production secret manager as `BREVO_API_KEY`.
4. Set `EMAIL_FROM` to an address on the authenticated domain, for example `Camera Rental <hello@mail.example.com>`, and set `EMAIL_REPLY_TO` to the staff reply mailbox.
5. Send one controlled production message to an internal test mailbox and record the Brevo `messageId`. Do not send customer-facing mail until the smoke check and rollback decision are recorded.

## 4. Backend service variables

Set these on both the API and worker, unless noted otherwise:

```text
NODE_ENV=production
PERSISTENCE_MODE=prisma
DATABASE_URL=<managed-postgres-tls-url>
FRONTEND_ORIGIN=https://www.example.com
API_PUBLIC_ORIGIN=https://api.example.com/api/v1
ADMIN_PASSWORD_HASH=<scrypt$...>
EMAIL_PROVIDER=brevo
EMAIL_FROM=Camera Rental <hello@mail.example.com>
EMAIL_REPLY_TO=support@example.com
BREVO_API_KEY=<secret-manager-value>
STORAGE_PROVIDER=s3
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_BUCKET=<production-r2-bucket>
S3_REGION=auto
S3_PUBLIC_BASE_URL=https://media.example.com
S3_FORCE_PATH_STYLE=false
EMAIL_WORKER_ENABLED=false
NOTIFICATION_SCHEDULER_ENABLED=false
WORKER_HEALTH_PORT=8080
```

The API should keep `EMAIL_WORKER_ENABLED=false` and `NOTIFICATION_SCHEDULER_ENABLED=false` when the separate worker service is enabled. Set `WORKER_HEALTH_PORT` only on the worker if the platform exposes a separate health port. Run the fail-closed check after secrets are injected:

```bash
pnpm run config:validate:production
```

Generate the bootstrap verifier locally and discard the plaintext password after setting it in the secret manager:

```bash
pnpm run auth:hash -- '<temporary-admin-password>'
```

## 5. Direct production release and evidence sequence

1. Push both repositories to their remotes and configure frozen-lockfile builds.
2. Provision the production database, R2 bucket/custom domain, Brevo domain, and secret-manager entries. Run `pnpm run config:validate:production` before deploying.
3. Take a production database backup and record its identifier before the first migration.
4. Deploy one backend instance with workers disabled, then run `pnpm run db:migrate:deploy` as a controlled release step. Do not run `prisma migrate dev` in production.
5. Check `GET /api/v1/health` and `GET /api/v1/health/ready`; verify the readiness payload reports `connected`.
6. Run a controlled production smoke flow using a designated internal test mailbox and synthetic/archivable equipment record: catalog, pricing, availability, booking, inquiry, admin approval, pickup, return, settings, availability-block create/update/delete, and queued outbox checks. Use fresh idempotency keys and record every request ID.
7. Start the worker deployment. Check `GET /health/worker` and confirm one scheduler/delivery cycle completes; a second worker should report a skipped cycle rather than duplicate delivery.
8. Validate one real Brevo delivery and one R2 presigned upload. Confirm the uploaded object is readable through the configured HTTPS custom domain, then remove the test object and archive/cancel the synthetic records through supported application flows.
9. Deploy the frontend with `NEXT_PUBLIC_API_URL` set to the production API origin, then monitor readiness, error rate, email failures, and storage failures during the initial traffic window.
10. Attach all request IDs, provider IDs, object keys, backup IDs, timestamps, test output, and warnings to the production release record.

## Evidence record

| Check | Result | Evidence / ID | Operator | Date |
|---|---|---|---|---|
| Production config validation | ☐ |  |  |  |
| API readiness | ☐ |  |  |  |
| Prisma migration deploy | ☐ |  |  |  |
| Public booking + inquiry | ☐ |  |  |  |
| Admin transitions | ☐ |  |  |  |
| Worker health + lease | ☐ |  |  |  |
| Brevo delivery | ☐ |  |  |  |
| R2 presign/upload/public read/delete | ☐ |  |  |  |
| Backup/restore to disposable database | ☐ |  |  |  |
| Rollback decision recorded | ☐ |  |  |  |

## Safety notes

- Never paste `DATABASE_URL`, `BREVO_API_KEY`, R2 access keys, or the plaintext admin password into this file.
- Use a provider-native production snapshot or `pg_dump` before migrations; restore it only into a disposable isolated database for verification, not a permanent staging service.
- A successful local run is not production evidence; retain the provider response, request ID, and timestamp for each production check.
