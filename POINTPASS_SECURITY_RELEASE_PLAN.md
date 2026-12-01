# PointPass — Coordinated Security Migration & Application Release Plan

**Remediation Branch:** `security/tenant-isolation-hotfix`  
**Deployed Production Baseline (`pointpass.pages.dev`):** `main` @ `7fec0a7` (2026-11-18)  
**Target Supabase Project:** `cxtmckbpnjxkrsuwlvwl` (`8` businesses, `19` passes)

---

## 1. Exact Files & Functions Affected

| Layer | File | Key Functions / Objects |
| :--- | :--- | :--- |
| **SQL Migration** | `supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql` | Revokes `PUBLIC`/`anon` on 8 tables; `private.security_secrets`; `public_claim_throttle`, `public_pass_refresh_throttle`, `cashier_lookup_throttle`; `get_public_business_by_slug`, `get_public_pass_status`, `claim_public_pass`, `cashier_lookup_pass`, `cashier_apply_action`, `grant_welcome_stamp`, `cleanup_expired_throttles` |
| **Server Functions** | `src/lib/wallet.functions.ts` | `fetchBusinessRowBySlug`, `refreshCustomerPassStatus`, `createWalletPass`, `updateWalletPass`, `lookupCustomerPass` |
| **Cashier POS UI** | `src/routes/scan.tsx` | `handlePassDetected`, `handleManualSubmit`, `handleApplyAction` (`pendingOpRef` idempotency stability, `0`-stamp accuracy) |
| **Customer Join UI** | `src/routes/join.$slug.tsx` | `ActivePass.passAccessToken` (`localStorage` only), `handleClaim` (`alreadyEnrolled`), `handleRefreshBalance` |
| **Verification** | `supabase/tests/verify_security_tenant_isolation.sql`, `scripts/test-concurrency-postgres.mjs`, `scripts/check-security-remediation.mjs` | Role/RLS/HMAC/cleanup SQL suite, multi-session concurrency script, static contract tests |

---

## 2. Application / Database Compatibility Matrix

| Flow | Old App (`7fec0a7`) + Old DB | Old App (`7fec0a7`) + New DB | New App (`security/tenant-isolation-hotfix`) + Old DB | New App + New DB |
| :--- | :--- | :--- | :--- | :--- |
| **Public Business Load (`/join/$slug`)** | Works | Works (`get_public_business_by_slug`) | Works | **Works** |
| **New Customer Enrollment (No OTP)** | Works | Works (extra `pass_access_token` ignored) | Works | **Works** (stores `passAccessToken`) |
| **Duplicate-Phone Claim** | Leaks existing pass | **Breaks** (`pass_serial: null` unhandled) | Leaks existing pass | **Works** (`alreadyEnrolled: true`, no leak) |
| **Customer Pass Refresh** | Works (insecure) | **Breaks** (`anon` `SELECT` revoked) | **Breaks** (`get_public_pass_status` 404) | **Works** (via `passAccessToken`; pre-migration passes keep cached view) |
| **Cashier Lookup (`/scan`)** | Works (insecure) | Works (when session valid) | Works (when session valid) | **Works** (requires valid `cashierSession` + throttle) |
| **Stamp / Redeem / Multi-Stamp** | Works (no idempotency) | **Breaks** (`Idempotency key is required`) | **Breaks** (7-arg `cashier_apply_action` 404) | **Works** (atomic `_count` + `pendingOpRef` idempotency) |
| **WalletWallet Issuance / Sync** | Works | Works | Works | **Works** (existing `wallet_serial` preserved) |

> [!IMPORTANT]
> **Coordinated Cutover Required:** Neither "Old App + New DB" nor "New App + Old DB" is fully compatible. Apply the SQL migration first, then immediately deploy the `security/tenant-isolation-hotfix` application build (1–2 minute cutover window).

---

## 3. Cloudflare Release Configuration & Requirements
- **Git / Pages Config:** `wrangler.json` defines `name: "pointpass"`, `pages_build_output_dir: "dist"`, and `scripts/fix-wrangler.js`. Automatic `main` branch deployment and Preview Deployments are configured in **Cloudflare Dashboard → Workers & Pages → pointpass → Settings → Builds & deployments** (not readable from local repo).
- **Environment Variables:** Existing Cloudflare variables (`SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SUPABASE_URL`, `WALLETWALLET_API_KEY`, `WALLETWALLET_API_URL`) are **sufficient** for `security/tenant-isolation-hotfix`. No new secrets or bindings are required.
- **WalletWallet Compatibility:** Fully compatible; `wallet_serial` values on all `19` existing passes are untouched.

---

## 4. Required Backup Procedure (Before Migration)
1. In **Supabase Dashboard (`cxtmckbpnjxkrsuwlvwl`) → Database → Backups**, verify the latest automated backup/snapshot.
2. Record baseline counts in **SQL Editor**:
   ```sql
   SELECT
     (SELECT count(*) FROM public.businesses) AS businesses_count,
     (SELECT count(*) FROM public.pass_instances) AS pass_instances_count,
     (SELECT count(*) FROM public.pass_transactions) AS pass_transactions_count;
   ```

---

## 5. Safe Coordinated Release Sequence

1. **Final Code Verification:** Confirm `tsc --noEmit`, `npm run lint`, `npm run build`, `check-security-remediation.mjs`, and `check-wallet-payload.mjs` pass on `security/tenant-isolation-hotfix`.
2. **Database Backup:** Complete Section 4 backup & baseline count check on `cxtmckbpnjxkrsuwlvwl`.
3. **Prepare Application Release:** Merge/PR `security/tenant-isolation-hotfix` → `main` (or trigger Cloudflare Pages build ready to deploy immediately after migration).
4. **Apply Security Migration:** Run `supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql` in **Supabase SQL Editor** for `cxtmckbpnjxkrsuwlvwl`.
5. **Run SQL Regression Suite:** Immediately run `supabase/tests/verify_security_tenant_isolation.sql` in **SQL Editor** (`BEGIN; ... ROLLBACK;`).
6. **Deploy Compatible Application:** Deploy `main` (with `security/tenant-isolation-hotfix` merged) to Cloudflare Pages (`pointpass.pages.dev`).
7. **Run Concurrency Tests:** Execute `node scripts/test-concurrency-postgres.mjs` with `CONFIRM_POINTPASS_TEST_DATABASE=1` and verify clean fixture teardown.
8. **Schedule Cleanup Job (Optional/Recommended):** Check `cron.job` for `cleanup-pointpass-throttles` and schedule `*/15 * * * *` if `pg_cron` is enabled.
9. **Post-Release Smoke Tests (Section 6):** Verify enrollment, duplicate-phone, cashier lookup/stamp/redeem, WalletWallet pass update, and `anon` REST block.

---

## 6. Post-Release Smoke Tests
1. **Tenant Isolation (`anon` REST):** `GET /rest/v1/businesses?select=id&limit=1` and `GET /rest/v1/pass_instances?select=id&limit=1` must return **`HTTP 401`** (permission denied).
2. **Customer Enrollment (`/join/testpass`):** Enroll a test phone without OTP → confirm `PP-XXXXX` serial, `1/8` welcome stamp, Apple/Google Wallet link, and `passAccessToken` in `localStorage`.
3. **Duplicate Phone:** Re-submit the same phone → confirm `"already enrolled"` message and no leaked serial/balance.
4. **Cashier Lookup & Stamping (`/scan`):** Unlock with cashier PIN, look up the `PP-XXXXX` code, add `+1` stamp, verify WalletWallet `PUT` succeeds, and redeem at target to confirm `0` stamps display accurately.

---

## 7. Rollback Procedures (Without Reopening PII Leaks)

- **Application Rollback:** In Cloudflare Pages **Deployments**, roll back to the previous deployment **only** if the DB was not migrated; if `20261130000000` is applied, keep the new app or hotfix forward (rolling back to `7fec0a7` breaks `/scan` idempotency).
- **Database Migration / Privilege Rollback:** **Do NOT** re-run `20261112000000` (`USING (true)` on `businesses`/`pass_instances`) — that would reopen the critical PII leak. If a specific RPC signature causes an unexpected issue, hotfix that single RPC in a new forward-only migration while keeping `REVOKE ALL ON businesses, pass_instances FROM PUBLIC, anon`.
- **Existing Customer Pass Compatibility:** Zero existing `wallet_serial` or `stamps`/`points` are modified by this migration, so no pass data rollback is needed.

---

## 8. Remaining Risks & Approval Checkpoints
- **Temporary Cutover Window:** Between Step 4 (SQL migration) and Step 6 (Cloudflare deploy), `pointpass.pages.dev` `/scan` actions will fail idempotency validation for ~1–2 minutes.
- **SQL & Concurrency Suites Pending Live Run:** `verify_security_tenant_isolation.sql` and `test-concurrency-postgres.mjs` have not yet executed against `cxtmckbpnjxkrsuwlvwl`.
- **Explicit Approval Checkpoints:**
  - [ ] **Checkpoint A:** Owner approves backup + running `20261130000000_security_tenant_isolation_hotfix.sql` and `verify_security_tenant_isolation.sql` on `cxtmckbpnjxkrsuwlvwl`.
  - [ ] **Checkpoint B:** Owner approves merging `security/tenant-isolation-hotfix` → `main` and deploying to Cloudflare Pages (`pointpass.pages.dev`).
