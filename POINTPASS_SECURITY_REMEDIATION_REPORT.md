# PointPass — Security Remediation & Tenant Isolation Report

**Branch:** `security/tenant-isolation-hotfix`  
**Base Branch:** `main`  
**Date:** 2026-11-30  
**Target Supabase Project:** `cxtmckbpnjxkrsuwlvwl`  
**Target App:** `https://pointpass.pages.dev`

---

## 1. Security Issues Fixed (Not Yet Deployed)

1. **Unrestricted `PUBLIC` & `anon` Table Exposure (`businesses`, `pass_instances`):**
   - Dropped `"Allow public read of all businesses"`, `"Allow public read of all pass instances"`, and `"anyone can claim a pass"`.
   - Explicitly revoked `ALL` privileges from **`PUBLIC` and `anon`** on `businesses`, `pass_instances`, `pass_transactions`, `cashier_sessions`, `branches`, `staff_members`, `staff_branch_assignments`, and `user_roles`, and revoked `INSERT, UPDATE, DELETE` from `authenticated` on `pass_instances`.
2. **Phone-Based Pass Recovery Leak Without OTP (`claim_public_pass`):**
   - New customers still enroll frictionlessly **without OTP**, receiving a `PP-XXXXX` serial, 1st welcome stamp, WalletWallet links, and a high-entropy `pass_access_token` (stored hashed in `pass_instances.access_token_hash`).
   - Duplicate-phone submissions still prevent duplicate passes (`is_resumed = true`), **without** returning the existing `pass_serial`, balance, `wallet_serial`, or WalletWallet link. `createWalletPass` and `join.$slug.tsx` show a clear `"already enrolled"` message instead.
3. **Short Pass-Number Enumeration & WalletWallet Serial Exposure (`get_public_pass_status`):**
   - Public pass refresh now requires `(slug, serial, access_token)` where `access_token` is verified against `access_token_hash`.
   - Returns 0 rows for both missing serials and invalid tokens (indistinguishable), **omits `wallet_serial`**, and adds a 30 req/min/IP rate limit in `refreshCustomerPassStatus`.
4. **Unauthenticated Cashier Lookup & Abuse Protection (`cashier_lookup_pass`, `lookupCustomerPass`):**
   - Preserves manual `PP-XXXXX` short-code and phone lookup for authorized cashiers.
   - Requires a valid, non-expired, non-revoked `cashierSession` (plus active staff/branch check) in both `lookupCustomerPass` and `cashier_lookup_pass`.
   - Removes the `admin` bypass, `claim_public_pass` creation fallback, and `pass_wallet_serial` from lookup responses.
   - Adds DB-backed `cashier_lookup_throttle` (120 lookups/60s per session) to stop automated scraping without impacting normal POS speed.
5. **Welcome Stamp Arbitrary Grant (`grant_welcome_stamp`):**
   - Revoked `EXECUTE` from `public, anon, authenticated` (kept `service_role` only); initial welcome stamp is now assigned atomically inside `claim_public_pass` on `INSERT` only.
6. **Transaction Idempotency & Atomic Multi-Stamp (`cashier_apply_action`, `scan.tsx`):**
   - Added `idempotency_key` + unique index `(business_id, idempotency_key)` on `pass_transactions`.
   - Retrying with the same key & matching payload returns the original `stamps_after`/`points_after`/`morphed_after`; reusing a key with a different pass, action, amount, or count raises `'Idempotency key conflict: payload mismatch'`.
   - Multi-stamp (`_count` 1–20) executes in a single atomic `UPDATE` + `INSERT`.
   - `scan.tsx` uses `pendingOpRef` so retries of a failed/timed-out operation reuse the exact same key, clearing it only after `res.recorded === true`.
   - Removed `Math.max(1, ...)` masking so `0` stamps after reward redemption display accurately as `0`.

---

## 2. Exact Files Changed

- [supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql)
- [src/lib/wallet.functions.ts](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/src/lib/wallet.functions.ts)
- [src/routes/scan.tsx](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/src/routes/scan.tsx)
- [src/routes/join.$slug.tsx](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/src/routes/join.$slug.tsx)
- [supabase/tests/verify_security_tenant_isolation.sql](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/supabase/tests/verify_security_tenant_isolation.sql)
- [scripts/check-security-remediation.mjs](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/scripts/check-security-remediation.mjs)
- [POINTPASS_SECURITY_REMEDIATION_REPORT.md](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/POINTPASS_SECURITY_REMEDIATION_REPORT.md)

---

## 3. Tests Executed & Results

| Check | Command | Result | Scope |
| :--- | :--- | :--- | :--- |
| Security Contract Tests | `node --test scripts/check-security-remediation.mjs` | **Passed (7/7)** | Local static/code & SQL contract verification |
| Wallet Payload Tests | `node scripts/check-wallet-payload.mjs` | **Passed** | Local unit test |
| TypeScript Type Check | `npx.cmd tsc --noEmit` | **Passed (0 errors)** | Local typecheck |
| ESLint | `npm.cmd run lint` | **Passed (0 errors, 14 pre-existing warnings)** | Local lint |
| Production Build | `npm.cmd run build` | **Passed** | Local Vite client + Nitro SSR build |
| SQL Integration Suite | `supabase/tests/verify_security_tenant_isolation.sql` | **Not Executed** | Local `supabase` CLI / `docker` not installed; must be run in staging Supabase SQL Editor |

---

## 4. Remaining Security Risks

1. **SQL Integration Suite Pending Live Postgres Execution:** `verify_security_tenant_isolation.sql` is written and covers all 14 cases inside `BEGIN ... ROLLBACK`, but could not run locally without `supabase` CLI / Docker.
2. **Legacy Customer `localStorage` Entries:** Customers who enrolled *before* this migration will not have `passAccessToken` in `localStorage`. On `/join/$slug`, they keep their cached view and are guided to open Apple/Google Wallet or ask the cashier; live web-page refresh applies to newly issued passes.
3. **Individual Staff PIN Lookup (`unlockCashierTerminal`):** `src/lib/wallet.functions.ts:1267` still queries `staff_members` via `anon` client (returns `0` rows under RLS); global PIN (`cashier_unlock`) works, while staff PIN lookup should be moved into a `SECURITY DEFINER` RPC in a follow-up.

---

## 5. Staging Verification Checklist

1. Apply [20261130000000_security_tenant_isolation_hotfix.sql](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql) to staging Supabase.
2. Execute [verify_security_tenant_isolation.sql](file:///c:/Users/hgend/Documents/antigravity/radiant-hawking/supabase/tests/verify_security_tenant_isolation.sql) in staging SQL Editor (`BEGIN ... ROLLBACK`) and confirm zero assertion errors.
3. Verify `anon` REST API (`GET /rest/v1/businesses`, `GET /rest/v1/pass_instances`) returns `HTTP 401` / `0` rows.
4. On staging `/join/testpass`:
   - Enroll a new phone number without OTP → verify `PP-XXXXX`, 1/8 welcome stamp, Apple/Google Wallet link, and `passAccessToken` saved in `localStorage`.
   - Re-submit the same phone number → verify `"already enrolled"` toast and no serial/balance/wallet leak.
   - Refresh balance → verify `get_public_pass_status` succeeds with `passAccessToken` and returns 0 rows without it.
5. On staging `/scan`:
   - Unlock with cashier PIN, manually look up the `PP-XXXXX` short code, award stamps, retry with same idempotency key, and redeem to `0` stamps.
