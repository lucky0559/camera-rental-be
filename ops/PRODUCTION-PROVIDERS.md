# Production provider setup: Cloudinary + Resend

This is the dashboard-only setup for the direct-production deployment. The frontend can stay on Vercel. The API and notification worker need the provider secrets in their hosting platform's production secret manager; never place them in the frontend or Git.

Cloudinary replaces the previous Cloudflare R2/S3 media path. The API signs a short-lived browser `POST` to Cloudinary, so production image bytes do not pass through the API and no custom media domain is required. Resend delivers the durable email outbox.

## What you need before starting

- A Cloudinary account and one product environment.
- A Resend account and a domain you control (a sending subdomain such as `mail.example.com` is recommended).
- The deployed Vercel frontend URL, for example `https://camera-rental-fe-six.vercel.app`.
- The deployed API HTTPS URL, for example `https://camera-rental-api.example.com`.
- A production PostgreSQL URL and access to the API/worker secret settings.
- An internal mailbox for one controlled email test.

## 1. Cloudinary dashboard setup

1. Sign in to [Cloudinary Console](https://console.cloudinary.com/) and open the product environment used by this application.
2. Open **Settings → Product environment → API Keys**. Copy the **Cloud name**, **API key**, and **API secret** into the API and worker secret manager as `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET`.
3. Do not create an unsigned upload preset for this flow. The backend returns a signed upload payload for each admin upload; the API secret must remain server-side.
4. Leave `CLOUDINARY_PUBLIC_BASE_URL` empty unless you have a Cloudinary delivery base you intentionally manage. The application then builds URLs from `https://res.cloudinary.com/<cloud-name>/image/upload/f_auto,q_auto/...`.
5. The application stores public IDs under `equipment/<equipment-id>/<uuid>`. Cloudinary image public IDs intentionally have no file extension; the delivery URL uses `f_auto,q_auto` to negotiate a browser-friendly format.
6. If the browser reports a CORS error while uploading, review Cloudinary's [client-side upload CORS guidance](https://cloudinary.com/documentation/client_side_uploading). Do not expose the API secret or switch to an unrestricted unsigned preset as a workaround.

Cloudinary's signed upload contract requires the backend to sign every upload field except `file`, `cloud_name`, `resource_type`, and `api_key`; signatures use the account API secret and are valid for one hour. The application signs `public_id` and `timestamp`, then sends the file directly to the Cloudinary upload endpoint. See the [Upload API reference](https://cloudinary.com/documentation/image_upload_api_reference) and [signature documentation](https://cloudinary.com/documentation/authentication_signatures).

## 2. Resend dashboard setup

1. Sign in to [Resend](https://resend.com/) and open **Domains → Add Domain**.
2. Add a sending subdomain such as `mail.example.com` (or use the apex domain if that is your policy). A subdomain keeps sending reputation separate from the website.
3. Resend displays DNS records. At your DNS provider, add every record exactly as displayed—normally one SPF record and the DKIM records; add the DMARC record Resend recommends if your domain does not already publish one. Keep a single SPF record for the domain.
4. Return to Resend and click **Verify**. Wait for DNS propagation until the domain is marked verified.
5. Open **API Keys → Create API Key**. Name it `camera-rental-production`, choose the narrowest sending permission available, and copy the key once into the API and worker secret manager as `RESEND_API_KEY`.
6. Use a sender address on the verified domain, for example `Camera Rental <bookings@mail.example.com>`, in `EMAIL_FROM`. Set `EMAIL_REPLY_TO` to the mailbox where staff should answer inquiries.

Resend's `resend.dev` sender is for testing and should not be used for customer delivery. See [domain management](https://resend.com/docs/dashboard/domains/introduction), [API keys](https://resend.com/docs/dashboard/api-keys/introduction), and [send email](https://resend.com/docs/api-reference/emails/send-email).

## 3. Production environment values

Set these values on both the API and worker deployments. The worker needs the same database, email, and Cloudinary values because it drains the outbox. When a separate worker is enabled, set `EMAIL_WORKER_ENABLED=false` and `NOTIFICATION_SCHEDULER_ENABLED=false` on API instances and leave them enabled on the worker.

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
EMAIL_TIMEOUT_MS=10000
EMAIL_MAX_ATTEMPTS=5

STORAGE_PROVIDER=cloudinary
CLOUDINARY_CLOUD_NAME=<cloud-name>
CLOUDINARY_API_KEY=<api-key>
CLOUDINARY_API_SECRET=<api-secret>
# Optional; omit to use the default res.cloudinary.com delivery URL.
CLOUDINARY_PUBLIC_BASE_URL=
STORAGE_UPLOAD_EXPIRY_SECONDS=900
STORAGE_MAX_UPLOAD_BYTES=10485760
```

The frontend deployment only needs `NEXT_PUBLIC_API_URL=https://camera-rental-api.example.com/api/v1`. Never prefix Cloudinary, Resend, database, or admin secrets with `NEXT_PUBLIC_`.

## 4. Vercel and API deployment settings

1. In the Vercel project, open **Settings → Environment Variables**, select **Production**, and set `NEXT_PUBLIC_API_URL` to the API origin above. Redeploy after saving.
2. In the API host, add the API/worker values from the table above to the **Production** environment. Use the platform's secret/reference fields for `DATABASE_URL`, `ADMIN_PASSWORD_HASH`, `RESEND_API_KEY`, and `CLOUDINARY_API_SECRET`.
3. Configure the API start command to run the compiled Nest entrypoint and configure the worker as a separate process using the repository's worker entrypoint. Both processes must use the same migration version and database.
4. Set the API CORS/origin value to the exact Vercel URL, including `https://` and no trailing slash. If the Vercel project later receives a custom domain, update `FRONTEND_ORIGIN` and redeploy.

## 5. Browser-only validation before opening traffic

Use the hosting dashboards and browser, not a local CLI, for this checklist:

1. Confirm the API health endpoint returns a live response and the readiness endpoint reports the PostgreSQL dependency as connected.
2. Sign in to the admin UI, create or open a disposable equipment record, and upload one JPEG under 10 MB. The browser should send a multipart `POST` to `api.cloudinary.com`; the API should never receive the image bytes.
3. Confirm the equipment image appears at the `res.cloudinary.com` URL returned by the API, then remove the test image. Cloudinary deletion uses the signed destroy API and requests CDN invalidation.
4. Submit one inquiry and one booking request using an internal mailbox. After the worker cycle, confirm the email-delivery record is `SENT` and the recipient receives the message from the verified Resend domain.
5. Archive the disposable equipment and cancel/close the synthetic request through supported admin flows. Keep the request IDs, Cloudinary public ID, and Resend message ID in the launch worksheet; never record secrets.

If an email or upload fails, keep the booking state intact, inspect the API request ID and provider dashboard event, and let the outbox retry. Do not mark a delivery sent manually.

## Guardrails

- Cloudinary's public delivery URL is the media domain for this application; Vercel's default hostname does not need to be registered with Cloudinary.
- Keep the Cloudinary API secret and Resend API key on the API/worker only; rotate both if they appear in logs, tickets, browser code, or chat.
- Keep the existing JPEG/PNG/WebP and 10 MB browser limits. Cloudinary usage is billed/limited by the selected product plan, so configure account alerts.
- There is one direct production environment. Use disposable records and an isolated database restore target for verification rather than a standing staging service.
