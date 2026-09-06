# Local PostgreSQL

The repository includes a development-only PostgreSQL service for exercising Prisma mode. It is not a production deployment and uses credentials intended only for a local machine.

```bash
docker compose up -d postgres
cp .env.example .env
# Set PERSISTENCE_MODE=prisma in .env, then:
pnpm run db:generate
pnpm run db:migrate:deploy
pnpm run start:dev
```

The API should report `connected` from `GET /api/v1/health/ready` after migrations complete. Run the worker separately with `pnpm run worker` and keep `EMAIL_PROVIDER=log` for a local sink. Stop the service with `docker compose down`; add `-v` only when intentionally discarding the local database volume.

The current automated checks validate the schema, migration SQL, transaction boundaries, and worker claims without a running daemon. A real PostgreSQL run is still required before production launch to record exclusion-conflict, rollback, backup/restore, and multi-worker evidence.
