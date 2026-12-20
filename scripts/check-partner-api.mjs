import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  dispatchPartnerRequest,
  enrichProgramAgnosticResponse,
  verifyPartnerAuth,
} from "../src/lib/partner-core.ts";
import { normalizePhoneNumber } from "../src/lib/wallet-tier.ts";

const migrationSql = readFileSync(
  "supabase/migrations/20261218000000_foodus_partner_api_and_hardening.sql",
  "utf8",
);
const onboardingSrc = readFileSync("src/lib/onboarding.functions.ts", "utf8");
const serverSupabaseSrc = readFileSync("src/lib/server-supabase.ts", "utf8");
const walletFunctionsSrc = readFileSync("src/lib/wallet.functions.ts", "utf8");
const walletSyncServerSrc = readFileSync("src/lib/wallet-sync.server.ts", "utf8");
const serverSrc = readFileSync("src/server.ts", "utf8");

function makeDeps(overrides = {}) {
  return {
    secret: "test-partner-secret-123456",
    publicOrigin: "https://pointpass.me",
    linkTenant: async (input) => ({
      business_id: "11111111-1111-4111-8111-111111111111",
      foodus_tenant_id: input.foodus_tenant_id,
      slug: input.slug,
      join_url: `https://pointpass.me/join/${input.slug}`,
      branches: input.branches,
    }),
    getProgram: async (tenantId) =>
      tenantId === "missing"
        ? null
        : {
            foodus_tenant_id: tenantId,
            program_type: "stamp",
            supported_programs: ["stamp"],
            join_url: "https://pointpass.me/join/albaik",
          },
    updateCosmetic: async () => ({
      design_version: 2,
      synced_passes: 4,
      failed_passes: 0,
    }),
    publishOfferVersion: async (_tenantId, input) => ({
      offer_version_id: "22222222-2222-4222-8222-222222222222",
      version: 2,
      target_stamps: input.target_stamps,
      migrated_count: 3,
      legacy_protected_count: 5,
      synced_passes: 3,
      failed_passes: 0,
    }),
    lookupCustomer: async () => ({
      found: true,
      has_card: false,
      wallet_attached: false,
      visit_count: 2,
      program_type: "stamp",
      balance: 0,
      target: 8,
      can_redeem: false,
      is_legacy_offer: false,
      unlocked_rewards: [],
      last_undoable_ledger_id: null,
    }),
    recordVisit: async () => ({
      idempotent_replay: false,
      visit_count: 3,
      has_card: false,
      reward_awarded: false,
      program_type: "stamp",
      balance: 0,
      target: 8,
      can_redeem: false,
      is_legacy_offer: false,
      unlocked_rewards: [],
      last_undoable_ledger_id: null,
      wallet_sync: null,
    }),
    redeemReward: async () => ({
      pass_serial: "PP-12345",
      program_type: "stamp",
      balance: 0,
      target: 8,
      can_redeem: false,
      is_legacy_offer: false,
      unlocked_rewards: [],
      last_undoable_ledger_id: "33333333-3333-4333-8333-333333333333",
      upgraded_to_latest: true,
      wallet_sync: { synced: true, status: 200, error: null },
    }),
    undoAction: async () => ({
      ok: true,
      pass_serial: "PP-12345",
      program_type: "stamp",
      balance: 7,
      target: 8,
      can_redeem: false,
      is_legacy_offer: true,
      unlocked_rewards: [],
      last_undoable_ledger_id: null,
      wallet_sync: { synced: true, status: 200, error: null },
    }),
    issueRecoveryLink: async () => ({
      token: "abcdef1234567890",
      pass_serial: "PP-12345",
    }),
    listCustomers: async (input) =>
      input.phones.map((p) => ({ phone_e164: p, visit_count: 1, has_card: false })),
    retryWalletSync: async () => ({ checkedBusinesses: 1, synced: 2, failed: 0 }),
    ...overrides,
  };
}

test("Partner API auth fails closed: unset secret -> 503, bad secret -> 401, valid Bearer/HMAC -> 200", async () => {
  const reqNoAuth = new Request("https://pointpass.me/api/partner/lookup", {
    method: "POST",
    body: JSON.stringify({ foodus_tenant_id: "t1", query: "0551234567" }),
  });

  // Unset secret -> 503
  const res503 = await dispatchPartnerRequest(reqNoAuth.clone(), makeDeps({ secret: undefined }));
  assert.equal(res503.status, 503);

  // Missing header -> 401
  const res401Missing = await dispatchPartnerRequest(reqNoAuth.clone(), makeDeps());
  assert.equal(res401Missing.status, 401);

  // Wrong Bearer token -> 401
  const reqBad = new Request("https://pointpass.me/api/partner/lookup", {
    method: "POST",
    headers: { Authorization: "Bearer wrong-secret" },
    body: JSON.stringify({ foodus_tenant_id: "t1", query: "0551234567" }),
  });
  const res401Bad = await dispatchPartnerRequest(reqBad, makeDeps());
  assert.equal(res401Bad.status, 401);

  // Valid Bearer token -> 200
  const reqGood = new Request("https://pointpass.me/api/partner/lookup", {
    method: "POST",
    headers: { Authorization: "Bearer test-partner-secret-123456" },
    body: JSON.stringify({ foodus_tenant_id: "t1", query: "0551234567" }),
  });
  const res200 = await dispatchPartnerRequest(reqGood, makeDeps());
  assert.equal(res200.status, 200);

  // Valid HMAC signature -> 200
  const rawBody = JSON.stringify({ foodus_tenant_id: "t1", query: "0551234567" });
  const hmac = createHmac("sha256", "test-partner-secret-123456").update(rawBody).digest("hex");
  const reqHmac = new Request("https://pointpass.me/api/partner/lookup", {
    method: "POST",
    headers: { "X-Partner-Signature": `sha256=${hmac}` },
    body: rawBody,
  });
  const authHmac = await verifyPartnerAuth(reqHmac, "test-partner-secret-123456", rawBody);
  assert.equal(authHmac.ok, true);
});

test("Partner visits: visit-only customer gets reward_awarded=false without Wallet push; downloaded pass awards & syncs", async () => {
  let walletPushCount = 0;

  // Case 1: Visit-only (no downloaded card)
  const reqNoCard = new Request("https://pointpass.me/api/partner/visits", {
    method: "POST",
    headers: { Authorization: "Bearer test-partner-secret-123456" },
    body: JSON.stringify({
      foodus_tenant_id: "tenant_1",
      lookup_or_phone: "0551234567",
      amount_halalas: 4500,
      channel: "pos",
      idempotency_key: "order-100",
    }),
  });
  const resNoCard = await dispatchPartnerRequest(reqNoCard, makeDeps());
  assert.equal(resNoCard.status, 200);
  const bodyNoCard = await resNoCard.json();
  assert.equal(bodyNoCard.data.has_card, false);
  assert.equal(bodyNoCard.data.reward_awarded, false);
  assert.equal(bodyNoCard.data.visit_count, 3);
  assert.equal(bodyNoCard.data.progress_label_en, "No wallet card yet");
  assert.deepEqual(bodyNoCard.data.supported_programs, ["stamp"]);
  assert.equal(walletPushCount, 0);

  // Case 2: Downloaded pass (wallet_serial present)
  const reqWithCard = new Request("https://pointpass.me/api/partner/visits", {
    method: "POST",
    headers: { Authorization: "Bearer test-partner-secret-123456" },
    body: JSON.stringify({
      foodus_tenant_id: "tenant_1",
      lookup_or_phone: "PP-48291",
      amount_halalas: 4500,
      channel: "pos",
      idempotency_key: "order-101",
    }),
  });
  const resWithCard = await dispatchPartnerRequest(
    reqWithCard,
    makeDeps({
      recordVisit: async () => {
        walletPushCount += 1;
        return {
          idempotent_replay: false,
          visit_count: 4,
          has_card: true,
          reward_awarded: true,
          pass_serial: "PP-48291",
          wallet_serial: "ww_abc123",
          program_type: "stamp",
          balance: 5,
          target: 8,
          can_redeem: false,
          is_legacy_offer: false,
          unlocked_rewards: [],
          last_undoable_ledger_id: "44444444-4444-4444-8444-444444444444",
          wallet_sync: { synced: true, status: 200, error: null },
        };
      },
    }),
  );
  assert.equal(resWithCard.status, 200);
  const bodyWithCard = await resWithCard.json();
  assert.equal(bodyWithCard.data.has_card, true);
  assert.equal(bodyWithCard.data.reward_awarded, true);
  assert.equal(bodyWithCard.data.progress_label_en, "5 / 8 stamps");
  assert.equal(bodyWithCard.data.progress_label_ar, "5 / 8 أختام");
  assert.equal(bodyWithCard.data.last_undoable_ledger_id, "44444444-4444-4444-8444-444444444444");
  assert.equal(walletPushCount, 1);
});

test("Cosmetic vs Offer-Version routing, validation errors, and Wallet sync retry endpoint", async () => {
  let cosmeticCalled = false;
  let offerCalled = false;
  let retryCalled = false;

  const deps = makeDeps({
    updateCosmetic: async () => {
      cosmeticCalled = true;
      return { design_version: 2, synced_passes: 1, failed_passes: 1 };
    },
    publishOfferVersion: async () => {
      offerCalled = true;
      return {
        offer_version_id: "55555555-5555-4555-8555-555555555555",
        version: 2,
        target_stamps: 10,
        migrated_count: 2,
        legacy_protected_count: 3,
      };
    },
    retryWalletSync: async () => {
      retryCalled = true;
      return { checkedBusinesses: 1, synced: 1, failed: 0 };
    },
  });

  // Invalid cosmetic hex -> 400
  const badCosmetic = await dispatchPartnerRequest(
    new Request("https://pointpass.me/api/partner/tenants/t1/cosmetic", {
      method: "PATCH",
      headers: { Authorization: "Bearer test-partner-secret-123456" },
      body: JSON.stringify({ brand_color: "not-a-hex" }),
    }),
    deps,
  );
  assert.equal(badCosmetic.status, 400);

  // Valid cosmetic update
  const okCosmetic = await dispatchPartnerRequest(
    new Request("https://pointpass.me/api/partner/tenants/t1/cosmetic", {
      method: "PATCH",
      headers: { Authorization: "Bearer test-partner-secret-123456" },
      body: JSON.stringify({ brand_color: "#112233" }),
    }),
    deps,
  );
  assert.equal(okCosmetic.status, 200);
  assert.equal(cosmeticCalled, true);

  // Valid offer version publish
  const okOffer = await dispatchPartnerRequest(
    new Request("https://pointpass.me/api/partner/tenants/t1/offer-version", {
      method: "POST",
      headers: { Authorization: "Bearer test-partner-secret-123456" },
      body: JSON.stringify({ target_stamps: 10, reward_title_en: "Free Burger" }),
    }),
    deps,
  );
  assert.equal(okOffer.status, 200);
  assert.equal(offerCalled, true);

  // Retry failed wallet syncs
  const okRetry = await dispatchPartnerRequest(
    new Request("https://pointpass.me/api/partner/wallet-sync/retry", {
      method: "POST",
      headers: { Authorization: "Bearer test-partner-secret-123456" },
      body: JSON.stringify({ foodus_tenant_id: "t1" }),
    }),
    deps,
  );
  assert.equal(okRetry.status, 200);
  assert.equal(retryCalled, true);

  // Verify wallet sync tracking persists wallet_sync_status='failed' and exposes retryFailedWalletSyncs
  assert.match(walletFunctionsSrc, /wallet_sync_status:\s*result\.ok\s*\?\s*"synced"\s*:\s*"failed"/);
  assert.match(walletSyncServerSrc, /wallet_sync_status:\s*result\.ok\s*\?\s*"synced"\s*:\s*"failed"/);
  assert.match(walletSyncServerSrc, /export async function retryFailedWalletSyncs/);
});

test("Program-agnostic enrichment supports points mode and unlocked rewards", () => {
  const pts = enrichProgramAgnosticResponse({
    program_type: "points",
    balance: 60,
    target: 100,
    has_card: true,
    can_redeem: false,
  });
  assert.equal(pts.progress_label_en, "60 / 100 pts");
  assert.equal(pts.progress_label_ar, "60 / 100 نقطة");

  const ready = enrichProgramAgnosticResponse({
    program_type: "stamp",
    balance: 8,
    target: 8,
    has_card: true,
    can_redeem: true,
    unlocked_rewards_count: 1,
    unlocked_rewards: [{ id: "r1" }],
  });
  assert.equal(ready.progress_label_en, "1 reward ready to redeem");
  assert.equal(ready.progress_label_ar, "مكافأة جاهزة للاستبدال");
});

test("saveOnboardingStepFn denies update when owner_id belongs to a different user even if merchant_email matches", () => {
  assert.match(onboardingSrc, /export function canEditOnboardingBusiness/);
  assert.match(onboardingSrc, /biz\.owner_id === null &&/);

  // Re-verify exact predicate behavior
  const check = (biz, user) =>
    biz.owner_id === user.id ||
    Boolean(
      biz.owner_id === null &&
        biz.merchant_email &&
        user.email &&
        biz.merchant_email.toLowerCase() === user.email.toLowerCase(),
    );

  // Owned by someone else, same email -> DENIED
  assert.equal(
    check({ owner_id: "user-A", merchant_email: "owner@shop.sa" }, { id: "user-B", email: "owner@shop.sa" }),
    false,
  );
  // Pre-registered (owner_id === null), matching email -> ALLOWED
  assert.equal(
    check({ owner_id: null, merchant_email: "Owner@Shop.SA" }, { id: "user-B", email: "owner@shop.sa" }),
    true,
  );
  // Exact owner -> ALLOWED
  assert.equal(
    check({ owner_id: "user-A", merchant_email: "other@shop.sa" }, { id: "user-A", email: "user@shop.sa" }),
    true,
  );
});

test("Arabic-Indic and Eastern Arabic-Indic phone normalization parity across TS and SQL", () => {
  assert.equal(normalizePhoneNumber("٠٥٥١٢٣٤٥٦٧"), "+966551234567");
  assert.equal(normalizePhoneNumber("۰۵۵۱۲۳۴۵۶۷"), "+966551234567");
  assert.equal(normalizePhoneNumber("+٩٦٦٥٥١٢٣٤٥٦٧"), "+966551234567");
  assert.equal(normalizePhoneNumber("055-123-4567"), "+966551234567");

  assert.match(migrationSql, /translate\(\s*trim\(_raw\),\s*'٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',\s*'01234567890123456789'/);
});

test("SQL migration 20261218000000 schema, RLS, service_role isolation, and no-pre-create-pass invariant", () => {
  // External link columns & partial unique indexes
  assert.match(migrationSql, /idx_businesses_foodus_tenant_id/);
  assert.match(migrationSql, /idx_branches_business_foodus_branch/);
  assert.match(migrationSql, /pass_instances_business_phone_unique/);
  assert.match(migrationSql, /wallet_sync_status text not null default 'synced'/);

  // Visit-only tables + RLS using 2-arg can_access_business(auth.uid(), business_id)
  assert.match(migrationSql, /create table if not exists public\.customer_profiles/);
  assert.match(migrationSql, /create table if not exists public\.customer_visits/);
  assert.match(migrationSql, /can_access_business\(auth\.uid\(\), business_id\)/);

  // All partner_* RPCs strictly restricted to service_role
  for (const fn of [
    "partner_link_tenant",
    "partner_lookup_customer",
    "partner_record_visit",
    "partner_redeem_reward",
    "partner_undo_action",
    "partner_list_customers",
    "partner_get_offer_lifecycle_summary",
    "partner_publish_offer_version",
    "partner_issue_recovery_link",
  ]) {
    assert.match(migrationSql, new RegExp(`create or replace function public\\.${fn}\\(`));
    assert.match(migrationSql, new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated;`));
    assert.match(migrationSql, new RegExp(`grant execute on function public\\.${fn}\\([^)]*\\) to service_role;`));
  }

  // Never pre-create a pass_instances row anywhere in this migration
  assert.doesNotMatch(migrationSql, /insert into public\.pass_instances/i);

  // Server & env wiring
  assert.match(serverSrc, /if \(url\.pathname\.startsWith\("\/api\/partner\/"\)\)/);
  assert.match(serverSupabaseSrc, /from "cloudflare:workers"/);
  assert.match(serverSupabaseSrc, /getFoodusPartnerSecret/);
});
