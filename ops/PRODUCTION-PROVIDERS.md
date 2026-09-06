# Production provider setup: Cloudflare R2 + Brevo

This project uses Cloudflare R2 for equipment images and Brevo for transactional email. R2 speaks the S3 API, so it reuses the existing `@aws-sdk/client-s3` storage code. Brevo is selected through the `EmailProvider` adapter and sends the existing text/HTML outbox payloads through `POST https://api.brevo.com/v3/smtp/email`.

There is one direct production environment; do not create a standing staging service. Use an internal mailbox, synthetic equipment record, and a disposable database restore target for launch verification.

## What you need before starting

- A domain you control, for example `example.com`.
- A deployed frontend HTTPS origin, for example `https://www.example.com`.
- A deployed API HTTPS origin, for example `https://api.example.com`.
- A production PostgreSQL URL.
- Access to the production host's secret manager.
- An internal mailbox that can receive the first controlled test email.

Never put API keys, database URLs, or the admin password in Git, this file, browser code, or chat.

## 1. Create the Cloudflare R2 bucket

1. Create or sign in to a Cloudflare account and enable R2 billing/subscription when the dashboard requests it. The free tier still requires an account and has monthly usage limits.
2. Open **R2 object storage** in the Cloudflare dashboard, choose **Create bucket**, and use a globally unique production name such as `camera-rental-prod-<short-id>`.
3. Keep the bucket private until the custom media domain is ready. Do not enable the `r2.dev` development URL for production; Cloudflare rate-limits it and labels it for non-production use.
4. In the bucket's **Settings**, connect a custom domain such as `media.example.com`. The domain must be a zone in the same Cloudflare account. Connecting a custom domain makes the bucket publicly readable, so use a bucket containing only intended public equipment images.
5. Add the R2 CORS policy from [`r2-cors.example.json`](r2-cors.example.json):
   - Replace `https://www.example.com` with the exact frontend origin.
   - Add the apex origin only if the frontend is also served there.
   - In **Bucket → Settings → CORS Policy**, choose the JSON editor, paste the R2-shaped `rules` document, and save.
   - If CORS changes do not appear through the custom domain, purge that hostname's cache before retesting.
6. Add a lifecycle rule for abandoned objects if desired. The application stores objects under `equipment/`; use a retention period that matches your business policy.

Cloudflare references: [S3 compatibility](https://developers.cloudflare.com/r2/api/s3/api/), [custom domains/public buckets](https://developers.cloudflare.com/r2/buckets/public-buckets/), and [CORS](https://developers.cloudflare.com/r2/buckets/cors/).

## 2. Create least-privilege R2 credentials

1. In R2, choose **Manage R2 API Tokens** or **Create API token**.
2. Name it `camera-rental-production` and grant **Object Read & Write** only for the production bucket.
3. Copy the Access Key ID and Secret Access Key once into the production secret manager. Do not commit them or use them in the frontend.
4. Copy your Cloudflare Account ID and use this S3 endpoint:

```text
https://<ACCOUNT_ID>.r2.cloudflarestorage.com
```

R2 uses `auto` as the S3 region. The custom media hostname, not the API endpoint, is the value used for public image URLs.

## 3. Create and authenticate the Brevo sender

1. Create or sign in to a Brevo account and open **Settings → Senders, Domains, IPs → Domains**.
2. Add a sending subdomain such as `mail.example.com` or `updates.example.com`. A subdomain keeps application reputation separate from the main website domain.
3. Authenticate the domain using Brevo's guided flow. If manual DNS is required, add every Brevo code, DKIM, and DMARC record exactly as displayed by Brevo. Do not invent record values or combine multiple SPF records incorrectly.
4. Wait for Brevo to show the domain as authenticated. DNS propagation can take up to 48 hours.
5. Add a sender under **Senders** after authentication. Use an address such as `hello@mail.example.com` and set `EMAIL_FROM` to `Camera Rental <hello@mail.example.com>`.
6. Set `EMAIL_REPLY_TO` to the mailbox where staff should answer inquiries, for example `support@example.com`.

Brevo references: [domain authentication](https://help.brevo.com/hc/en-us/articles/12163873383186-Authenticate-your-domain-with-Brevo-Brevo-code-DKIM-DMARC) and [transactional email API](https://developers.brevo.com/reference/send-transac-email).

## 4. Create the Brevo API key

1. Open **Settings → API Keys** in Brevo.
2. Create a key named `camera-rental-production`.
3. Copy it once into the production secret manager as `BREVO_API_KEY`.
4. Keep this key on the API and worker only. It must never be exposed through `NEXT_PUBLIC_*` variables or sent to the browser.

The backend sends `api-key: <key>` to Brevo, includes `sender`, `to`, `subject`, `textContent`, and `htmlContent`, and records Brevo's returned `messageId` in the durable email outbox.

## 5. Configure production secrets

Set these values on the API and worker. The worker needs the same provider credentials because it delivers the outbox. Keep `EMAIL_WORKER_ENABLED=false` and `NOTIFICATION_SCHEDULER_ENABLED=false` on API instances when the separate worker process is enabled.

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
EMAIL_TIMEOUT_MS=10000
EMAIL_MAX_ATTEMPTS=5

STORAGE_PROVIDER=s3
S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=camera-rental-prod-<short-id>
S3_ACCESS_KEY_ID=<secret-manager-value>
S3_SECRET_ACCESS_KEY=<secret-manager-value>
S3_PUBLIC_BASE_URL=https://media.example.com
S3_FORCE_PATH_STYLE=false
```

Generate the admin verifier locally and discard the plaintext password after storing the verifier:

```bash
pnpm run auth:hash -- '<temporary-admin-password>'
```

## 6. Validate before deployment

From `camera-rental-be`, inject the secret-manager values into the release job and run:

```bash
pnpm run config:validate:production
pnpm run db:migrate:deploy
```

The configuration check fails closed unless Prisma persistence, HTTPS origins, an scrypt admin verifier, `EMAIL_PROVIDER=brevo` with `BREVO_API_KEY`, and S3-compatible storage values are present. It never prints secrets.

## 7. Direct-production smoke test

Record request IDs, timestamps, provider message IDs, and the R2 object key in the release worksheet.

1. Deploy one API instance with workers disabled.
2. Run database migrations after taking a production backup.
3. Check `GET /api/v1/health` and `GET /api/v1/health/ready`; readiness must report `connected`.
4. Use an internal mailbox and synthetic/archivable equipment record to submit one inquiry and one booking request.
5. Start the worker and check `GET /health/worker`.
6. Confirm the queued email becomes `SENT` and save the Brevo `messageId` from the admin email-delivery record/log evidence.
7. From the admin UI, presign an image upload, upload the bytes directly to the returned URL with `Content-Type`, and verify the object through `https://media.example.com/...`.
8. Remove the test image and archive/cancel the synthetic records using supported application flows.
9. If the email or storage check fails, leave the booking state intact, inspect the request ID, and allow the outbox retry; do not mark an email sent manually.

## Free-tier guardrails

- R2's free allowance is monthly and usage-based; configure billing alerts even if expected usage is below the free tier.
- Brevo's free plan is capped at 300 emails per day. Alert on queued/failed counts before reaching the cap.
- Keep image uploads constrained to the existing JPEG/PNG/WebP and size limits.
- Never use `r2.dev` as the production media URL.
- Rotate provider keys if they appear in a log, shell history, ticket, or chat message.
