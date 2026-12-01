# PointPass — Controlled Security Deployment & Verification Report

**Branch:** `security/tenant-isolation-hotfix`  
**Supabase Project:** `cxtmckbpnjxkrsuwlvwl` (`ap-southeast-2`, Postgres `17.11.0.003`)  
**Cloudflare Pages Project:** `pointpass` (currently serving `main` @ `7fec0a7`, deployment `f73692d9-f4ec-42de-a7d2-8841c5143b4b`)  
**Date:** 2026-12-01

---

## 1. Database Backup Status
- **Completed:** Exported full JSON snapshot of `businesses`, `pass_instances`, `pass_transactions`, `branches`, `staff_members`, `user_roles`, and `supabase_migrations.schema_migrations` to `C:\Users\hgend\.gemini\antigravity\brain\90921a0d-df32-4587-8277-88573d4be113\scratch\backup_cxtmckbpnjxkrsuwlvwl.json` (`79,650` bytes, verified valid UTF-8 JSON).
- **Baseline & Post-Test Counts (100% Preserved):**
  - `businesses`: `8` → `8`
  - `pass_instances`: `19` → `19`
  - `pass_transactions`: `18` → `18`
  - `leftover_test_businesses` (`conc-test-*`, `sec-test-*`): `0`

---

## 2. Migration Execution Status
- **Applied:** `supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql` was applied to `cxtmckbpnjxkrsuwlvwl` via `npx supabase db query --remote --yes --file ...` and recorded in `supabase_migrations.schema_migrations` (`version = '20261130000000'`).
- **Bug Discovered & Fixed During Migration:**
  - Initial execution failed cleanly (rolled back via `BEGIN; ... COMMIT;`) with `ERROR: 42P13: cannot change return type of existing function` on `get_public_business_by_slug(text)` because the live function had fewer OUT parameters.
  - Added `DROP FUNCTION IF EXISTS public.get_public_business_by_slug(text);` before `CREATE OR REPLACE FUNCTION`, then re-applied cleanly.
- **HMAC Secret Verified:** `private.security_secrets` holds `claim_throttle_hmac` (`32` bytes), inaccessible to `PUBLIC`, `anon`, and `authenticated`.
- **`pg_cron` Status:** Not enabled (`pg_cron_enabled = 0`); `cleanup_expired_throttles()` is deployed and verified, awaiting optional `pg_cron` scheduling.

---

## 3. Executed Database & Security Verification Results

| Check | Target | Result | Notes |
| :--- | :--- | :--- | :--- |
| **SQL Regression Suite** (`verify_security_tenant_isolation.sql`) | `cxtmckbpnjxkrsuwlvwl` | **PASSED** | Executed inside `BEGIN; ... ROLLBACK;`. Verified `aclexplode()` (`PUBLIC` = 0 privileges), `anon`/`authenticated` privileges, `SET LOCAL ROLE anon` & `authenticated`, `claim_public_pass`, `get_public_pass_status` token-before-throttle, `cashier_lookup_pass`, `cashier_apply_action` idempotency/conflict/atomic multi-stamp, `grant_welcome_stamp` restriction, and `cleanup_expired_throttles`. |
| **Multi-Session Concurrency Test** (`test-concurrency-postgres.mjs`) | `cxtmckbpnjxkrsuwlvwl` | **PASSED** | Verified 15 concurrent HTTP `claim_public_pass` requests (10 succeeded: 1 created, 9 duplicate-resumed with null credentials; 5 throttled; 1 persisted pass), 10 concurrent identical idempotency retries (all returned `4` stamps, persisted `stamps = 4`, `1` `pass_transactions` row), and conflicting payload rejection. |
| **Live `anon` REST API Lockdown** | `cxtmckbpnjxkrsuwlvwl` | **PASSED** | `businesses`: **HTTP 401**; `pass_instances`: **HTTP 401**; `grant_welcome_stamp`: **HTTP 401**; `cashier_lookup_pass` (empty token): **HTTP 400** (`Cashier session invalid or expired`); `get_public_business_by_slug('testpass')`: **HTTP 200** (`1` row); `get_public_pass_status` (invalid token): **HTTP 200 `[]`**. |

### Bug Discovered & Fixed in SQL Regression Suite
- `verify_security_tenant_isolation.sql` initially failed on `authenticated must NOT have SELECT on public.pass_transactions` because `20260920010000_phase1_foundation_hardening.sql` intentionally grants RLS-scoped `SELECT` on `pass_transactions` and `cashier_sessions` to `authenticated` for merchant/manager dashboards. Updated the test to assert `authenticated` has zero privileges on throttle/secret tables and no `INSERT/UPDATE/DELETE` on `pass_instances`, `pass_transactions`, or `cashier_sessions`.

---

## 4. Local Code & Build Verification Results
- `node --test scripts/check-security-remediation.mjs` → **Passed (8/8)**
- `node scripts/check-wallet-payload.mjs` → **Passed**
- `npx.cmd tsc --noEmit` → **Passed (0 errors)**
- `npm.cmd run lint` → **Passed (0 errors, 14 pre-existing warnings)**
- `npm.cmd run build` → **Passed**

---

## 5. Not Yet Executed (Awaiting Explicit Approval)
- **Merge & Cloudflare Deployment:** `security/tenant-isolation-hotfix` has **not** been merged/pushed to `main`, and Cloudflare Pages (`pointpass.pages.dev`) has **not** been deployed (still serving `main` @ `7fec0a7`).
- **Live End-to-End UI & WalletWallet Smoke Tests on `pointpass.pages.dev`:** Cannot pass on `/scan` stamping or `/join/$slug` refresh until the compatible `security/tenant-isolation-hotfix` code is deployed to Cloudflare Pages.

---

## 6. Final Readiness Assessment
- **Database (`cxtmckbpnjxkrsuwlvwl`):** **Verified & Hardened** — all security controls, RLS, HMAC throttling, idempotency, and SQL/concurrency tests passed with zero data loss.
- **Next Step (Requires Your Explicit Approval):** Merge `security/tenant-isolation-hotfix` → `main` and deploy to Cloudflare Pages (`pointpass.pages.dev`), then run live UI/WalletWallet/Arabic-English smoke tests on `/join/testpass` and `/scan`.

---

## 7. Section 19 Final Deployment Audit (Read-Only)

- **Branch & `HEAD` SHA:** `security/tenant-isolation-hotfix` (branched from `main` @ `7fec0a74bb754443f5fdf5b6a8aed43f682a184e`, working tree contains only the intended remediation changes; no `.env*` secrets or scratch files are tracked/staged in Git).
- **Backup Artifact & `pg_dump` Readiness:**
  - `backup_cxtmckbpnjxkrsuwlvwl.json` (`79,650` bytes, outside repo in scratch directory) is a **data-only JSON export** (not a restorable PostgreSQL DDL/RLS/functions dump).
  - `pg_dump` is **not installed** locally; `npx supabase` (`3.4.0`) is installed and authenticated, and `npx supabase db dump --remote` (requires Docker) or a Supabase Dashboard backup can be used if a full DDL+data SQL dump is desired before merge.
- **`get_public_business_by_slug(text)` Live Verification:**
  - Confirmed via `pg_proc`: `TABLE(id uuid, slug text, name text, name_ar text, name_en text, logo_url text, brand_color text, accent_color text, program_type program_type, offer_ar text, offer_en text, stamps_required integer, target_stamps integer, sar_per_point integer, points_per_reward integer, template_id text)`. Zero private fields (`owner_id`, `merchant_email`, secrets) exposed.
- **`pg_cron` & Cleanup Job:**
  - `SELECT * FROM cron.job;` returned `ERROR: 42P01: relation "cron.job" does not exist` (`pg_cron` is not enabled yet; **non-blocking** for initial release, schedule `*/15 * * * *` once enabled).
- **Post-Deployment Smoke Test Checklist (After Cloudflare Deploy):**
  1. `GET /rest/v1/businesses?select=id&limit=1` and `GET /rest/v1/pass_instances?select=id&limit=1` with `anon` key → confirm `HTTP 401`.
  2. `/join/testpass` → enroll new test phone (no OTP) → confirm `PP-XXXXX`, `1/8` stamp, WalletWallet link, and `passAccessToken` in `localStorage`.
  3. `/join/testpass` → re-submit same phone → confirm `"already enrolled"` message with no leaked serial/balance/token.
  4. `/scan` → unlock with business PIN, manually look up `PP-XXXXX`, add `+1` stamp, verify WalletWallet update, and redeem to `0` stamps.
- **Deployment Recommendation:** **GO** for merging `security/tenant-isolation-hotfix` → `main` and deploying to Cloudflare Pages (`pointpass.pages.dev`) to resolve the active version skew against the already-migrated database (`cxtmckbpnjxkrsuwlvwl`).
