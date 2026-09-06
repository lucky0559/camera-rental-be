# Database migration runbook

The initial migration is applied with `pnpm run db:migrate:deploy` during a controlled release. The application never runs `migrate dev` or destructive schema changes at boot.

## Before applying

1. Take and verify a PostgreSQL backup for the target environment.
2. Confirm `DATABASE_URL` points to the intended database and that the release is in maintenance or read-only mode if the operator requires it.
3. Run `pnpm run db:generate` and the backend verification commands from the release checklist.
4. Before applying `20260905010000_rental_allocation_exclusion`, confirm the deploy role can install/use `btree_gist` and check for overlapping active allocations:

   ```sql
   SELECT a1.equipment_id, a1.start_date, a1.end_date, a2.start_date, a2.end_date
   FROM rental_allocations a1
   JOIN rental_allocations a2 ON a1.equipment_id = a2.equipment_id AND a1.id < a2.id
   WHERE a1.active AND a2.active
     AND daterange(a1.start_date, a1.end_date + 1, '[)') && daterange(a2.start_date, a2.end_date + 1, '[)');
   ```

    Resolve every returned collision before the exclusion constraint is installed; the migration intentionally fails instead of silently changing a live booking.

5. Before applying `20260905020000_email_outbox_claims`, verify that the release role can alter the `EmailDeliveryStatus` enum and create the claim indexes. Existing `QUEUED`, `SENT`, and `FAILED` rows remain valid; rows left in `PROCESSING` are reclaimed after their `locked_until` lease expires.
6. Before applying `20260905030000_idempotency_keys`, verify that the release role can create the `IdempotencyStatus` enum, unique scope/key index, and lease index. Existing API instances can continue in memory mode until the migration is applied; after cutover, completed responses remain replayable across restarts.
7. Before applying `20260906000000_availability_block_exclusion`, check for overlapping manual blocks:

   ```sql
   SELECT a1.equipment_id, a1.start_date, a1.end_date, a2.start_date, a2.end_date
   FROM availability_blocks a1
   JOIN availability_blocks a2 ON a1.equipment_id = a2.equipment_id AND a1.id < a2.id
   WHERE daterange(a1.start_date, a1.end_date + 1, '[)') && daterange(a2.start_date, a2.end_date + 1, '[)');
   ```

   Resolve every returned collision before deployment; the migration intentionally fails rather than silently changing a manual block.

## Rollback / forward-fix

Prisma migrations are forward-only in shared environments. If the deployment must be reverted, deploy the previous application version only when it remains compatible with the migrated schema. Do not delete rows or reverse this migration automatically.

If the migration fails, leave the database unchanged when PostgreSQL rolls back the failed transaction, inspect the failed statement and Prisma migration table, then apply a reviewed corrective migration. For an exclusion-constraint conflict, resolve or explicitly retire the overlapping allocation and rerun the migration; never drop the constraint to make an approval succeed. If data restoration is required, stop writes, restore the verified backup to a new database, validate the application against it, and switch `DATABASE_URL` during a controlled cutover.

The approval path uses a serializable transaction that claims the pending booking and inserts one active allocation per equipment item. PostgreSQL error `23P01` is surfaced as `AVAILABILITY_CONFLICT`; the application must not retry that error as a generic transient failure.

The email worker claims rows with `FOR UPDATE SKIP LOCKED`, records `locked_by`/`locked_until`, and finalizes only while it owns the lease. The compatibility interceptor may append a missing outbox row but never deletes or rewrites existing delivery state; provider outcomes and manual retries use lease-aware updates. Mutable catalog, availability, settings, identity, and session writes bypass that interceptor and use their explicit repository transaction boundaries. If a worker is interrupted, wait for the lease to expire before retrying, and inspect `PROCESSING` rows before any manual repair.

The idempotency table may contain `PROCESSING` rows after a crashed API process. Do not delete an active claim immediately; wait for `locked_until` to pass so a retry can take it over. Completed rows are the source of truth for replay and should be retained according to the environment's data-retention policy.

Record the migration name, operator, backup identifier, verification results, and any forward-fix in the release log.
