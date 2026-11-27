# Camera Rental direct-production launch worksheet

Use this worksheet for the first real production deployment. There is no standing staging environment in this release path. Put secrets in the hosting provider's production secret manager, never in `.env`, Git, or chat. For dashboard-only account instructions, use [`PRODUCTION-PROVIDERS.md`](PRODUCTION-PROVIDERS.md).

## 1. Values to decide

| Value | Production value | Where it goes |
|---|---|---|
| Frontend origin | `https://camera-rental-fe-six.vercel.app` | `FRONTEND_ORIGIN`, Vercel/API settings |
| API origin | `https://camera-rental-api.example.com` | `API_PUBLIC_ORIGIN`, backend settings |
| Database URL | Managed Postgres TLS URL | `DATABASE_URL` secret |
| Cloudinary cloud name | `<cloud-name>` | `CLOUDINARY_CLOUD_NAME` |
| Cloudinary API key | `<api-key>` | `CLOUDINARY_API_KEY` |
| Cloudinary API secret | `<api-secret>` | `CLOUDINARY_API_SECRET` secret |
| Public media base | `res.cloudinary.com` default or an intentional HTTPS base | optional `CLOUDINARY_PUBLIC_BASE_URL` |
| Resend sending domain | `mail.example.com` | authenticated DNS + `EMAIL_FROM` |
| Admin bootstrap verifier | generated `scrypt$...` value | `ADMIN_PASSWORD_HASH` secret |

## 2. Cloudinary dashboard checklist

1. In [Cloudinary Console](https://console.cloudinary.com/), select the production product environment.
2. In **Settings → Product environment → API Keys**, copy cloud name, API key, and API secret to the API and worker secret settings.
3. Do not create an unsigned upload preset for this app. The backend signs each admin upload and the browser posts directly to Cloudinary.
4. Leave `CLOUDINARY_PUBLIC_BASE_URL` empty unless a custom delivery base is intentionally configured. The default URL is `https://res.cloudinary.com/<cloud-name>/image/upload/f_auto,q_auto/...`.

## 3. Resend dashboard checklist

1. In [Resend](https://resend.com/), open **Domains → Add Domain** and add `mail.example.com` (or another domain you control).
2. Add every SPF, DKIM, and recommended DMARC record Resend displays at your DNS provider. Keep one SPF record for the domain.
3. Verify the domain in Resend, then create a sending API key under **API Keys** and store it as `RESEND_API_KEY` on the API and worker.
4. Set `EMAIL_FROM` to an address on the verified domain and `EMAIL_REPLY_TO` to the staff mailbox.

## 4. Backend and frontend variables

Set these on both API and worker unless noted. With a separate worker, disable API workers and enable them only on the worker.

```text
NODE_ENV=production
PERSISTENCE_MODE=prisma
DATABASE_URL=<managed-postgres-tls-url>
FRONTEND_ORIGIN=https://camera-rental-fe-six.vercel.app
API_PUBLIC_ORIGIN=https://camera-rental-api.example.com/api/v1
ADMIN_PASSWORD_HASH=<scrypt$...>

EMAIL_PROVIDER=resend
EMAIL_FROM=Camera Rental <bookings@mail.example.com>
EMAIL_REPLY_TO=staff@example.com
RESEND_API_KEY=<secret-manager-value>

STORAGE_PROVIDER=cloudinary
CLOUDINARY_CLOUD_NAME=<cloud-name>
CLOUDINARY_API_KEY=<api-key>
CLOUDINARY_API_SECRET=<secret-manager-value>
CLOUDINARY_PUBLIC_BASE_URL=
STORAGE_UPLOAD_EXPIRY_SECONDS=900
STORAGE_MAX_UPLOAD_BYTES=10485760

EMAIL_WORKER_ENABLED=false
NOTIFICATION_SCHEDULER_ENABLED=false
WORKER_HEALTH_PORT=8080
```

On Vercel, set only `NEXT_PUBLIC_API_URL=https://camera-rental-api.example.com/api/v1` in the **Production** environment. Do not expose provider secrets through `NEXT_PUBLIC_*` variables.

## 5. Direct production release and evidence sequence

1. Push the frontend and backend repositories and configure frozen-lockfile builds in their hosting dashboards.
2. Add the production values above to API/worker secret settings; the release job must fail if the production configuration check reports missing values.
3. Take a database backup, apply the checked-in migrations, and verify API health/readiness from the hosting dashboard.
4. Run a controlled smoke flow with an internal mailbox and disposable equipment/request: catalog, pricing, availability, booking, inquiry, admin approval, pickup/return, settings, availability blocks, and queued email.
5. Start the worker, verify `/health/worker`, and confirm a single scheduler/delivery cycle completes.
6. Upload one JPEG under 10 MB from the admin UI. Confirm the browser makes a multipart `POST` to Cloudinary, the image loads from `res.cloudinary.com`, then remove the test image and record its public ID.
7. Confirm the internal mailbox receives the Resend message and record the provider message ID. Archive/cancel all synthetic records.
8. Deploy or redeploy the Vercel frontend with the API URL and monitor readiness, HTTP errors, email failures, and Cloudinary upload/delete failures.

## Evidence record

| Check | Result | Evidence / ID | Operator | Date |
|---|---|---|---|---|
| Production config validation | ☐ |  |  |  |
| API readiness | ☐ |  |  |  |
| Prisma migration deploy | ☐ |  |  |  |
| Public booking + inquiry | ☐ |  |  |  |
| Admin transitions | ☐ |  |  |  |
| Worker health + lease | ☐ |  |  |  |
| Resend delivery | ☐ |  |  |  |
| Cloudinary upload/public read/delete | ☐ |  |  |  |
| Backup/restore to disposable database | ☐ |  |  |  |
| Rollback decision recorded | ☐ |  |  |  |

## Safety notes

- Never paste `DATABASE_URL`, `RESEND_API_KEY`, `CLOUDINARY_API_SECRET`, or the plaintext admin password into this file.
- A Vercel default hostname is a valid `FRONTEND_ORIGIN`; Cloudinary's default delivery hostname is the media URL, so no custom media domain is required.
- Use a disposable isolated database restore target for verification instead of a permanent staging service.
