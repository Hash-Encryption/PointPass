# PointPass — Database Security Verification Guide

**Branch:** `security/tenant-isolation-hotfix`  
**Existing PointPass Supabase Project Reference:** `cxtmckbpnjxkrsuwlvwl` (`https://cxtmckbpnjxkrsuwlvwl.supabase.co`)

---

## 1. Existing Project Identification
PointPass is in active development/testing with no real customers (`8` test businesses, `19` test passes currently in `cxtmckbpnjxkrsuwlvwl`). Verification runs against `cxtmckbpnjxkrsuwlvwl` using strict non-destructive safeguards so all existing test data is preserved.

## 2. Required Environment Variables
Create a local, git-ignored `.env.test.local` (never commit):

```env
SUPABASE_TEST_URL=https://cxtmckbpnjxkrsuwlvwl.supabase.co
SUPABASE_TEST_ANON_KEY=<anon-key>
SUPABASE_TEST_SERVICE_ROLE_KEY=<service-role-key>
DATABASE_URL=postgresql://postgres:<db-password>@db.cxtmckbpnjxkrsuwlvwl.supabase.co:5432/postgres
CONFIRM_POINTPASS_TEST_DATABASE=1
```

## 3. Safe Database Backup / Export Before Migration
Before applying any migration in Supabase Dashboard:
1. Check **Database → Backups** in Supabase Dashboard (or take a manual snapshot/dump if on Pro/CLI).
2. Alternatively, export current row counts for sanity comparison:
   ```sql
   SELECT
     (SELECT count(*) FROM public.businesses) AS businesses_count,
     (SELECT count(*) FROM public.pass_instances) AS pass_instances_count,
     (SELECT count(*) FROM public.pass_transactions) AS pass_transactions_count;
   ```

## 4. Migration Inspection & Application
1. Confirm `20261130000000_security_tenant_isolation_hotfix.sql` has not yet been applied (e.g., `get_public_pass_status` does not exist yet).
2. In **Supabase Dashboard → SQL Editor** (for project `cxtmckbpnjxkrsuwlvwl`), run the full contents of:
   - `supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql`
3. Verify zero existing rows in `businesses`, `pass_instances`, or `pass_transactions` were altered or deleted.

## 5. SQL Regression Suite Execution
Run the entire contents of `supabase/tests/verify_security_tenant_isolation.sql` in **SQL Editor**.
- Wrapped in `BEGIN; ... ROLLBACK;`.
- Uses uniquely prefixed test fixtures (`sec-test-a`, `sec-test-b`, `sec-test-inactive`).
- Exercises `aclexplode()` for `PUBLIC`, `has_table_privilege()` for `anon`/`authenticated`, and `SET LOCAL ROLE anon` / `authenticated`.
- Rolls back all test rows automatically at the end.

## 6. Multi-Session Concurrency Tests
With `.env.test.local` loaded in your shell:

```powershell
node scripts/test-concurrency-postgres.mjs
```

- Requires `CONFIRM_POINTPASS_TEST_DATABASE=1` and positively verifies `cxtmckbpnjxkrsuwlvwl` (refusing unknown project refs).
- Fires concurrent `Promise.all` HTTP RPC requests against a temporary `conc-test-<timestamp>` business.
- Verifies persisted `pass_instances.stamps` and `pass_transactions` counts.

## 7. Safe Test Fixture Creation & Cleanup
- `verify_security_tenant_isolation.sql` rolls back all fixtures via `ROLLBACK;`.
- `scripts/test-concurrency-postgres.mjs` deletes only `WHERE id = bizId` (`conc-test-<timestamp>`), cascading to its passes, sessions, and transactions without touching any pre-existing records or unrelated throttle rows.

## 8. HMAC Secret Verification
Verify in SQL Editor that `private.security_secrets` exists, holds a 32-byte `claim_throttle_hmac` secret, and is inaccessible to `anon` and `authenticated`:

```sql
SELECT key_name, octet_length(secret_bytes) AS secret_bytes_len FROM private.security_secrets;
```

## 9. Throttle Cleanup Verification & Scheduling
Check if `pg_cron` is enabled and check for an existing job before scheduling:

```sql
SELECT jobid, jobname, schedule, command FROM cron.job WHERE jobname = 'cleanup-pointpass-throttles';
```

If zero rows are returned, schedule:

```sql
SELECT cron.schedule(
  'cleanup-pointpass-throttles',
  '*/15 * * * *',
  $$SELECT public.cleanup_expired_throttles();$$
);
```

## 10. Recovery Procedure if a Test Fails
- `verify_security_tenant_isolation.sql` is inside `BEGIN; ... ROLLBACK;` — any error automatically rolls back all test inserts.
- If `scripts/test-concurrency-postgres.mjs` fails mid-run, its `finally` block still deletes `conc-test-<timestamp>`. Confirm cleanup via:
  ```sql
  SELECT id, slug FROM public.businesses WHERE slug LIKE 'conc-test-%' OR slug LIKE 'sec-test-%';
  ```
- Note: Existing `localStorage` passes created before `20261130000000` lack `passAccessToken`, so `join.$slug.tsx` keeps their cached view without calling `get_public_pass_status`.
