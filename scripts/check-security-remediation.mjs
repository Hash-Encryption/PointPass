import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migrationSql = readFileSync(
  "supabase/migrations/20261130000000_security_tenant_isolation_hotfix.sql",
  "utf8",
);
const staffPinMigrationSql = readFileSync(
  "supabase/migrations/20261201000000_cashier_unlock_by_staff_pin.sql",
  "utf8",
);
const walletFunctionsTs = readFileSync("src/lib/wallet.functions.ts", "utf8");
const scanTsx = readFileSync("src/routes/scan.tsx", "utf8");
const joinTsx = readFileSync("src/routes/join.$slug.tsx", "utf8");
const sqlTest = readFileSync("supabase/tests/verify_security_tenant_isolation.sql", "utf8");

test("Migration 20261130000000 revokes PUBLIC and anon table exposure", () => {
  assert.match(migrationSql, /drop policy if exists "Allow public read of all businesses"/i);
  assert.match(migrationSql, /revoke all on public\.businesses from public, anon/i);
  assert.match(migrationSql, /drop policy if exists "Allow public read of all pass instances"/i);
  assert.match(migrationSql, /drop policy if exists "anyone can claim a pass"/i);
  assert.match(migrationSql, /revoke all on public\.pass_instances from public, anon/i);
  assert.match(
    migrationSql,
    /revoke insert, update, delete on public\.pass_instances from authenticated/i,
  );
  assert.match(migrationSql, /revoke all on public\.pass_transactions from public, anon/i);
  assert.match(migrationSql, /revoke all on public\.cashier_sessions from public, anon/i);
});

test("Migration 20261130000000 prevents phone-based pass recovery leak and locks grant_welcome_stamp", () => {
  assert.match(
    migrationSql,
    /revoke all on function public\.grant_welcome_stamp\(text\) from public, anon, authenticated/i,
  );
  assert.match(
    migrationSql,
    /grant execute on function public\.grant_welcome_stamp\(text\) to service_role/i,
  );
  assert.match(migrationSql, /pass_access_token text/i);
  assert.match(migrationSql, /access_token_hash bytea/i);
  assert.match(migrationSql, /public_claim_throttle/i);
  assert.match(migrationSql, /private\.security_secrets/i);
  assert.match(migrationSql, /extensions\.hmac\(/i);
  assert.match(migrationSql, /cleanup_expired_throttles/i);
  assert.match(migrationSql, /Too many claim requests/i);
  // Existing phone must return null serial/stamps/wallet_serial/access_token
  assert.match(migrationSql, /if _existing_pass\.id is not null then\s*-- Duplicate phone/i);
});

test("Migration 20261130000000 validates access token BEFORE consuming refresh throttle", () => {
  const statusFn = migrationSql.slice(
    migrationSql.indexOf("create or replace function public.get_public_pass_status"),
    migrationSql.indexOf("-- 5. LOCK DOWN grant_welcome_stamp"),
  );
  assert.ok(
    statusFn.indexOf("p.access_token_hash = extensions.digest") <
      statusFn.indexOf("insert into public.public_pass_refresh_throttle"),
    "Token validation must occur BEFORE consuming public_pass_refresh_throttle",
  );
  assert.ok(
    !statusFn.includes("wallet_serial"),
    "get_public_pass_status must not return wallet_serial",
  );
});

test("verify_security_tenant_isolation.sql uses aclexplode() for PUBLIC and exercises SET LOCAL ROLE", () => {
  assert.match(sqlTest, /aclexplode\(/i);
  assert.ok(!sqlTest.includes("has_table_privilege('public'"));
  assert.match(sqlTest, /set local role anon/i);
  assert.match(sqlTest, /set local role authenticated/i);
});

test("Migration 20261130000000 enforces cashier session and per-session throttle in cashier_lookup_pass", () => {
  assert.match(
    migrationSql,
    /create or replace function public\.cashier_lookup_pass\(\s*_slug text,\s*_query text,\s*_session_token text\s*\)/i,
  );
  assert.match(
    migrationSql,
    /if _session_token is null or trim\(_session_token\) = '' then\s*raise exception 'Cashier session invalid or expired'/i,
  );
  assert.match(migrationSql, /cashier_lookup_throttle/i);
  assert.match(migrationSql, /Too many lookup requests/i);
});

test("Migration 20261130000000 enforces mandatory idempotency, concurrency lock, and conflict check", () => {
  assert.match(migrationSql, /Idempotency key is required/i);
  assert.match(migrationSql, /pg_advisory_xact_lock\(/i);
  assert.match(migrationSql, /Idempotency key conflict: payload mismatch/i);
  assert.match(migrationSql, /coalesce\(_existing_tx\.stamps_after, _pass\.stamps\)/i);
  assert.match(migrationSql, /_stamp_delta := _effective_count/i);
});

test("wallet.functions.ts enforces accessToken on refresh, blocks phone recovery leak, and secures lookup", () => {
  const refreshSection = walletFunctionsTs.slice(
    walletFunctionsTs.indexOf("const refreshPassSchema"),
    walletFunctionsTs.indexOf("const createPassSchema"),
  );
  assert.match(refreshSection, /accessToken:\s*z\.string\(\)\.min\(16\)/);
  assert.match(refreshSection, /checkPublicRefreshRateLimit/);
  assert.ok(!refreshSection.includes("Math.max(1,"), "refresh must not mask 0 stamps as 1");

  const createSection = walletFunctionsTs.slice(
    walletFunctionsTs.indexOf("export const createWalletPass"),
    walletFunctionsTs.indexOf("export const updateWalletPass"),
  );
  assert.match(createSection, /alreadyEnrolled:\s*true/);
  assert.ok(!createSection.includes("grant_welcome_stamp"), "must not call grant_welcome_stamp");

  const lookupSection = walletFunctionsTs.slice(
    walletFunctionsTs.indexOf("const lookupCustomerSchema"),
    walletFunctionsTs.indexOf("const unlockTerminalSchema"),
  );
  assert.ok(!lookupSection.includes(".optional().nullable()"), "cashierSession must be required");
  assert.ok(!lookupSection.includes("claim_public_pass"), "lookup must not create passes");
  assert.ok(!lookupSection.includes("createAdminSupabaseClient"), "lookup must not bypass session");
  assert.ok(!lookupSection.includes("Math.max(1,"), "lookup must not mask 0 stamps as 1");
});

test("scan.tsx and join.$slug.tsx preserve idempotency key stability and passAccessToken", () => {
  assert.match(scanTsx, /pendingOpRef/);
  assert.ok(!scanTsx.includes("Math.max(1,"), "scan.tsx must not mask 0 stamps as 1");
  assert.match(joinTsx, /passAccessToken/);
  assert.match(joinTsx, /alreadyEnrolled/);
  assert.ok(
    !joinTsx.includes('urlParams.get("token")'),
    "join.$slug.tsx must not read pass access tokens from URL query parameters",
  );
});

test("unlockCashierTerminal uses SECURITY DEFINER cashier_unlock_by_staff_pin without anon staff table queries", () => {
  assert.match(staffPinMigrationSql, /security definer/i);
  assert.match(staffPinMigrationSql, /set search_path = public, extensions, pg_temp/i);
  assert.match(
    staffPinMigrationSql,
    /revoke all on function public\.cashier_unlock_by_staff_pin\(text, text, text, text\) from public/i,
  );
  assert.match(
    staffPinMigrationSql,
    /grant execute on function public\.cashier_unlock_by_staff_pin\(text, text, text, text\) to anon, authenticated, service_role/i,
  );
  assert.match(staffPinMigrationSql, /cashier_staff_pin_business_throttle/i);
  assert.match(
    staffPinMigrationSql,
    /revoke all on public\.cashier_staff_pin_business_throttle from public, anon, authenticated/i,
  );
  assert.match(staffPinMigrationSql, /cleanup_expired_throttles/i);

  const unlockStart = walletFunctionsTs.indexOf("export const unlockCashierTerminal");
  const unlockNextExport = walletFunctionsTs.indexOf("export const ", unlockStart + 1);
  const unlockSection = walletFunctionsTs.slice(
    unlockStart,
    unlockNextExport === -1 ? walletFunctionsTs.length : unlockNextExport,
  );
  assert.match(unlockSection, /rpc\("cashier_unlock_by_staff_pin"/);
  assert.ok(
    !unlockSection.includes('.from("staff_members")'),
    "unlockCashierTerminal must not query staff_members via anon client",
  );
  assert.ok(
    !unlockSection.includes("staff_branch_assignments"),
    "unlockCashierTerminal must not query staff_branch_assignments via anon client",
  );
});
