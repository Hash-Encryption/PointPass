# PointPass — Isolated Supabase Staging Verification Guide

**Branch:** `security/tenant-isolation-hotfix`  
**Production Project Reference (DO NOT USE):** `cxtmckbpnjxkrsuwlvwl`

---

## 1. Create a Separate Supabase Staging Project
1. Sign in to the [Supabase Dashboard](https://supabase.com/dashboard).
2. Click **New Project** (e.g., `pointpass-staging`) in the same organization.
3. Choose a strong database password and save it securely.
4. Confirm the new project's **Project Reference** (in **Project Settings → General → Reference ID**) is **different** from `cxtmckbpnjxkrsuwlvwl`.

## 2. Required Extensions & Settings
- Ensure `pgcrypto` is enabled in schema `extensions` (already created by `20260822000000_cashier_security.sql` via `CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;`).
- Ensure the `private` schema is **not** added to **Project Settings → API → Exposed schemas** (only `public` should be exposed).
- Optional for scheduled cleanup: enable `pg_cron` under **Database → Extensions**.

## 3. Configure Local Credentials Safely (Never Commit)
`.gitignore` already excludes `.env`, `.env.*`, and `*.local`. Create `.env.staging.local` (never commit it) using the keys from **Project Settings → API** and **Project Settings → Database → Connection string (URI)**:

```env
SUPABASE_TEST_URL=https://<staging-ref>.supabase.co
SUPABASE_TEST_ANON_KEY=<staging-anon-key>
SUPABASE_TEST_SERVICE_ROLE_KEY=<staging-service-role-key>
DATABASE_URL=postgresql://postgres:<staging-db-password>@db.<staging-ref>.supabase.co:5432/postgres
CONFIRM_STAGING_TESTS=1
```

## 4. Verify the Project Reference
Before running any SQL or script, confirm the target URL and `DATABASE_URL` contain `<staging-ref>` and **not** `cxtmckbpnjxkrsuwlvwl`.

## 5. Apply Migrations to Staging
Ensure all prior migrations in `supabase/migrations/` are applied to the staging database in chronological order, ending with:
- `supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql`

*(Via Supabase Dashboard → **SQL Editor**, or `supabase db push` if Supabase CLI is installed and linked to `<staging-ref>`.)*

## 6. Execute the SQL Regression Suite
Open **SQL Editor** on `<staging-ref>` and run the entire contents of:
- `supabase/tests/verify_security_tenant_isolation.sql`

The script runs inside `BEGIN; ... ROLLBACK;` with isolated test fixtures (`sec-test-a`, `sec-test-b`, `sec-test-inactive`), exercises `SET LOCAL ROLE anon` and `SET LOCAL ROLE authenticated`, and rolls back all test data automatically.

## 7. Execute Multi-Request Concurrency Tests
Load your `.env.staging.local` variables into your shell and run:

```powershell
node scripts/test-concurrency-postgres.mjs
```

The script refuses to run if `SUPABASE_TEST_URL` matches `cxtmckbpnjxkrsuwlvwl`, cannot be parsed, or lacks `CONFIRM_STAGING_TESTS=1`. It creates a single temporary business (`conc-test-<timestamp>`), executes concurrent `Promise.all` requests, verifies persisted `pass_instances.stamps` and `pass_transactions` counts, and deletes only that test business in `finally`.

## 8. Configure `pg_cron` Without Duplicate Jobs
In staging **SQL Editor**, check for an existing job first:

```sql
SELECT jobid, jobname, schedule, command FROM cron.job WHERE jobname = 'cleanup-pointpass-throttles';
```

Only if zero rows are returned, schedule the job:

```sql
SELECT cron.schedule(
  'cleanup-pointpass-throttles',
  '*/15 * * * *',
  $$SELECT public.cleanup_expired_throttles();$$
);
```

## 9. Inspect & Clean Up Test-Created Records
- `verify_security_tenant_isolation.sql` rolls back automatically (`ROLLBACK;`).
- `scripts/test-concurrency-postgres.mjs` deletes its `conc-test-*` business (cascading to its `pass_instances`, `pass_transactions`, and `cashier_sessions`).
- To verify no leftover test businesses remain:
  ```sql
  SELECT id, slug FROM public.businesses WHERE slug LIKE 'conc-test-%' OR slug LIKE 'sec-test-%';
  ```
- Expired throttle rows from concurrency tests can be cleaned via `SELECT public.cleanup_expired_throttles();` once 10 minutes have elapsed.
