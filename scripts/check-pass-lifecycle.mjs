import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  buildBaselineWalletPassPayload,
  buildWalletPassPayload,
} from "../src/lib/wallet-payload.ts";

const lifecycleMigrationSql = readFileSync(
  "supabase/migrations/20261216000000_pass_lifecycle_and_recovery.sql",
  "utf8",
);

test("Cosmetic silent update omits changeMessage and notification on WalletWallet payloads", () => {
  const silentPro = buildWalletPassPayload({
    serial: "PP-12345",
    businessName: "Roast House",
    offer: "Free Latte",
    offerAr: "لاتيه مجاني",
    programType: "stamp",
    stamps: 3,
    points: 0,
    morphed: false,
    targetStamps: 8,
    silent: true,
    notification: "Should not be sent",
    stripUrl: "https://pointpass.pages.dev/api/strip/roast.png?stamps=3&target=8&v=2",
  });
  assert.equal(silentPro.notification, undefined);
  assert.equal(silentPro.headerFields[0].changeMessage, undefined);
  assert.equal(silentPro.backFields[0].changeMessage, undefined);
  assert.match(String(silentPro.stripURL), /[?&]v=2/);

  const silentFree = buildBaselineWalletPassPayload({
    serial: "PP-12345",
    businessName: "Roast House",
    offer: "Free Latte",
    programType: "stamp",
    stamps: 3,
    points: 0,
    morphed: false,
    targetStamps: 8,
    silent: true,
    notification: "Should not be sent",
  });
  assert.equal(silentFree.notification, undefined);
  assert.equal(silentFree.headerFields[0].changeMessage, undefined);
  assert.equal(silentFree.primaryFields[0].changeMessage, undefined);
  assert.equal(silentFree.backFields[0].changeMessage, undefined);
});

test("preferredLang='ar' renders Arabic labels and Arabic reward title with fallback", () => {
  const arPass = buildBaselineWalletPassPayload({
    serial: "PP-54321",
    businessName: "محمصة القهوة",
    offer: "Free Latte",
    offerAr: "لاتيه مجاني",
    preferredLang: "ar",
    programType: "stamp",
    stamps: 2,
    points: 0,
    morphed: false,
    targetStamps: 8,
  });
  assert.equal(arPass.headerFields[0].label, "الأختام");
  assert.equal(arPass.secondaryFields[1].label, "المكافأة");
  assert.equal(arPass.secondaryFields[1].value, "لاتيه مجاني");

  const arFallback = buildBaselineWalletPassPayload({
    serial: "PP-54322",
    businessName: "Roast House",
    offer: "Free Latte",
    offerAr: null,
    preferredLang: "ar",
    programType: "stamp",
    stamps: 2,
    points: 0,
    morphed: false,
    targetStamps: 8,
  });
  assert.equal(arFallback.secondaryFields[1].value, "Free Latte");
});

test("allowGeoAlerts=false strips locations from WalletWallet payload (Pro-ready guard)", () => {
  const muted = buildWalletPassPayload({
    serial: "PP-99999",
    businessName: "Roast House",
    offer: "Free Coffee",
    programType: "stamp",
    stamps: 1,
    points: 0,
    morphed: false,
    targetStamps: 8,
    allowGeoAlerts: false,
    locations: [{ latitude: 24.7136, longitude: 46.6753, relevantText: "Near store" }],
  });
  assert.equal(muted.locations, undefined);

  const allowed = buildWalletPassPayload({
    serial: "PP-99999",
    businessName: "Roast House",
    offer: "Free Coffee",
    programType: "stamp",
    stamps: 1,
    points: 0,
    morphed: false,
    targetStamps: 8,
    allowGeoAlerts: true,
    locations: [{ latitude: 24.7136, longitude: 46.6753, relevantText: "Near store" }],
  });
  assert.equal(Array.isArray(allowed.locations), true);
  assert.equal(allowed.locations.length, 1);
});

test("Migration 20261216000000 defines immutable offer_versions, frozen rewards, ledger, recovery tokens, and Option B guard", () => {
  assert.match(lifecycleMigrationSql, /create table if not exists public\.offer_versions/i);
  assert.match(lifecycleMigrationSql, /offer_versions_one_current_per_business_uidx/i);
  assert.match(lifecycleMigrationSql, /create table if not exists public\.customer_rewards/i);
  assert.match(lifecycleMigrationSql, /create table if not exists public\.loyalty_ledger/i);
  assert.match(lifecycleMigrationSql, /create table if not exists public\.pass_recovery_tokens/i);
  assert.match(lifecycleMigrationSql, /add column if not exists design_version integer/i);
  assert.match(lifecycleMigrationSql, /add column if not exists allow_geo_alerts boolean/i);
  assert.match(lifecycleMigrationSql, /add column if not exists preferred_lang text/i);
  // Option B: existing claimed pass returns null serial/stamps/wallet_serial/access_token
  assert.match(
    lifecycleMigrationSql,
    /if _existing_pass\.wallet_serial is not null or _existing_pass\.access_token_hash is not null then/i,
  );
  // Pre-pass phone-only hydration still works when wallet_serial IS NULL AND access_token_hash IS NULL
  assert.match(lifecycleMigrationSql, /Pre-pass phone-only exception/i);
  // Authorized recovery + undo + pass options RPCs
  assert.match(lifecycleMigrationSql, /create or replace function public\.publish_offer_version/i);
  assert.match(lifecycleMigrationSql, /create or replace function public\.cashier_undo_action/i);
  assert.match(
    lifecycleMigrationSql,
    /create or replace function public\.cashier_update_pass_option/i,
  );
  assert.match(
    lifecycleMigrationSql,
    /create or replace function public\.issue_pass_recovery_link/i,
  );
  assert.match(
    lifecycleMigrationSql,
    /create or replace function public\.redeem_pass_recovery_token/i,
  );
});

import { resolveBilingualText } from "../src/lib/bilingual.ts";

const walletFunctionsSource = readFileSync("src/lib/wallet.functions.ts", "utf8");
const recoverRouteSource = readFileSync("src/routes/recover.$token.tsx", "utf8");

test("resolveBilingualText falls back cleanly for Arabic-only and English-only merchants", () => {
  // Arabic-only merchant viewed in English and Arabic
  assert.equal(resolveBilingualText("", "مقهى الركن", "en"), "مقهى الركن");
  assert.equal(resolveBilingualText(null, "مقهى الركن", "ar"), "مقهى الركن");

  // English-only merchant viewed in Arabic and English
  assert.equal(resolveBilingualText("Calm Corner", "", "ar"), "Calm Corner");
  assert.equal(resolveBilingualText("Calm Corner", null, "en"), "Calm Corner");

  // Both filled: respects active locale
  assert.equal(resolveBilingualText("Free Coffee", "قهوة مجانية", "ar"), "قهوة مجانية");
  assert.equal(resolveBilingualText("Free Coffee", "قهوة مجانية", "en"), "Free Coffee");

  // Wallet payload with Arabic-only reward still renders cleanly even when preferredLang='en'
  const arOnlyPayload = buildBaselineWalletPassPayload({
    serial: "PP-77777",
    businessName: "مقهى الركن",
    offer: "",
    offerAr: "قهوة مجانية",
    preferredLang: "en",
    programType: "stamp",
    stamps: 1,
    points: 0,
    morphed: false,
    targetStamps: 8,
  });
  assert.equal(arOnlyPayload.secondaryFields[1].value, "قهوة مجانية");
});

test("redeem_pass_recovery_token allows idempotent reads within 15-min window and /recover/$token leaks zero PII", () => {
  const redeemSection = lifecycleMigrationSql.slice(
    lifecycleMigrationSql.indexOf("create or replace function public.redeem_pass_recovery_token"),
  );
  assert.match(redeemSection, /if _tok\.expires_at <= now\(\) then/i);
  assert.match(redeemSection, /set used_at = coalesce\(used_at, now\(\)\)/i);
  assert.ok(
    !redeemSection.includes("if _tok.used_at is not null then\n    return"),
    "redeem_pass_recovery_token must NOT reject repeated reads within the 15-minute window",
  );

  assert.match(recoverRouteSource, /noindex, nofollow/);
  assert.match(recoverRouteSource, /og:title/);
  assert.match(recoverRouteSource, /og:description/);
  // Meta tags must stay generic (no customer phone or passSerial interpolated in head)
  const headSection = recoverRouteSource.slice(
    recoverRouteSource.indexOf("head:"),
    recoverRouteSource.indexOf("loader:"),
  );
  assert.ok(!headSection.includes("passSerial") && !headSection.includes("customerPhone"));
});

test("undoCashierAction triggers WalletWallet PUT sync when wallet_serial is present", () => {
  const undoStart = walletFunctionsSource.indexOf("export const undoCashierAction");
  const undoEnd = walletFunctionsSource.indexOf("const passOptionSchema", undoStart);
  const undoSection = walletFunctionsSource.slice(undoStart, undoEnd);

  assert.match(undoSection, /rpc\("cashier_undo_action"/);
  assert.match(undoSection, /if \(res\.wallet_serial\)/);
  assert.match(
    undoSection,
    /walletFetch\(\s*"PUT",\s*`\/passes\/\$\{encodeURIComponent\(res\.wallet_serial\)\}`/,
  );
  assert.match(undoSection, /walletSynced/);
});

import { normalizeCashierLookupQuery } from "../src/lib/wallet-tier.ts";

const lookupFixMigrationSql = readFileSync(
  "supabase/migrations/20261216010000_fix_cashier_lookup_pass.sql",
  "utf8",
);

test("normalizeCashierLookupQuery handles all Saudi phone formats, PP-XXXXX, and raw 5/6-digit codes", () => {
  assert.equal(normalizeCashierLookupQuery("0565114955").normalized, "+966565114955");
  assert.equal(normalizeCashierLookupQuery("565114955").normalized, "+966565114955");
  assert.equal(normalizeCashierLookupQuery("966565114955").normalized, "+966565114955");
  assert.equal(normalizeCashierLookupQuery("+966565114955").normalized, "+966565114955");
  assert.equal(normalizeCashierLookupQuery("PP-48291").normalized, "PP-48291");
  assert.equal(normalizeCashierLookupQuery("pp-48291").normalized, "PP-48291");
  assert.equal(normalizeCashierLookupQuery("48291").normalized, "PP-48291");
  assert.equal(normalizeCashierLookupQuery("482910").normalized, "PP-482910");
});

test("Migration 20261216010000 fixes unassigned _undo_row record crash and keeps business_id tenant scoping", () => {
  assert.ok(
    !lookupFixMigrationSql.includes("_undo_row record"),
    "Must NOT use unassigned PL/pgSQL record variable _undo_row",
  );
  assert.match(lookupFixMigrationSql, /_undo_ledger_id uuid := null/i);
  assert.match(lookupFixMigrationSql, /_undo_event_type text := null/i);
  assert.match(lookupFixMigrationSql, /_undo_created_at timestamptz := null/i);
  assert.match(lookupFixMigrationSql, /where p\.business_id = _business\.id/i);
  assert.match(lookupFixMigrationSql, /_pp_candidate/i);
});

test("cashierSession Zod regex accepts both 48-char staff-PIN and 64-char global-PIN hex tokens across all endpoints", () => {
  assert.match(
    walletFunctionsSource,
    /export const CASHIER_SESSION_RE = \/\^\[a-f0-9\]\{48,64\}\$\//,
  );
  assert.ok(
    !walletFunctionsSource.includes("^[a-f0-9]{64}$"),
    "No cashier endpoint may reject valid 48-char hex staff-PIN session tokens",
  );
  const re = /^[a-f0-9]{48,64}$/;
  assert.equal(re.test("a".repeat(48)), true, "Must accept 48-char hex (gen_random_bytes(24))");
  assert.equal(re.test("f".repeat(64)), true, "Must accept 64-char hex (gen_random_bytes(32))");
  assert.equal(re.test(""), false, "Must reject empty string");
  assert.equal(re.test("a".repeat(47)), false, "Must reject short token");
  assert.equal(re.test("g".repeat(48)), false, "Must reject non-hex characters");
});
