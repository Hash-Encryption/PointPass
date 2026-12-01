#!/usr/bin/env node
/**
 * Multi-Session Concurrency Integration Test (Staging / Local Supabase)
 *
 * Uses separate HTTP/PostgreSQL connections via @supabase/supabase-js Promise.all
 * to prove concurrent behavior for:
 *   1. Public claim throttling (same business & same normalized phone)
 *   2. Cashier idempotency (identical concurrent retries + conflicting payload)
 *   3. Atomic multi-stamp operations
 *
 * Usage:
 *   SUPABASE_TEST_URL=... SUPABASE_TEST_ANON_KEY=... SUPABASE_TEST_SERVICE_ROLE_KEY=... \
 *     node scripts/test-concurrency-postgres.mjs
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const POINTPASS_TEST_PROJECT_REF = "cxtmckbpnjxkrsuwlvwl";
const url = process.env["SUPABASE_TEST_URL"];
const anonKey = process.env["SUPABASE_TEST_ANON_KEY"];
const serviceKey = process.env["SUPABASE_TEST_SERVICE_ROLE_KEY"];
const confirmPointPassDb = process.env["CONFIRM_POINTPASS_TEST_DATABASE"] === "1";

if (!url || !anonKey || !serviceKey) {
  console.log(
    "SKIP: Set SUPABASE_TEST_URL, SUPABASE_TEST_ANON_KEY, SUPABASE_TEST_SERVICE_ROLE_KEY, and CONFIRM_POINTPASS_TEST_DATABASE=1 to run multi-session concurrency tests against the PointPass test database.",
  );
  process.exit(0);
}

let parsedUrl;
try {
  parsedUrl = new URL(url);
} catch {
  console.error("REFUSING: SUPABASE_TEST_URL is not a valid URL.");
  process.exit(1);
}

const hostMatch = parsedUrl.hostname.match(/^([a-z0-9-]+)\.supabase\.co$/i);
const targetRef = hostMatch?.[1]?.toLowerCase() ?? null;
const isLocal = parsedUrl.hostname === "127.0.0.1" || parsedUrl.hostname === "localhost";

if (!targetRef && !isLocal) {
  console.error("REFUSING: Could not positively identify Supabase project reference from URL.");
  process.exit(1);
}

if (!isLocal && targetRef !== POINTPASS_TEST_PROJECT_REF) {
  console.error(
    `REFUSING: Unknown Supabase project reference (${targetRef}). Only PointPass test project (${POINTPASS_TEST_PROJECT_REF}) or localhost is permitted.`,
  );
  process.exit(1);
}

if (!confirmPointPassDb) {
  console.error(
    `REFUSING: Explicit authorization required. Re-run with CONFIRM_POINTPASS_TEST_DATABASE=1 after confirming target (${targetRef ?? parsedUrl.hostname}).`,
  );
  process.exit(1);
}

console.log(`Target verified: ${targetRef ?? parsedUrl.hostname}`);

const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
const anon = () => createClient(url, anonKey, { auth: { persistSession: false } });

const testSlug = `conc-test-${Date.now()}`;
const cashierToken = crypto.randomBytes(32).toString("hex");
const tokenHashHex = "\\x" + crypto.createHash("sha256").update(cashierToken).digest("hex");

let bizId = null;

try {
  const { data: biz, error: bizErr } = await admin
    .from("businesses")
    .insert({
      slug: testSlug,
      name_ar: "اختبار التزامن",
      name_en: "Concurrency Test Store",
      program_type: "stamp",
      target_stamps: 5,
      status: "active",
    })
    .select("id")
    .single();
  assert.ifError(bizErr);
  bizId = biz.id;

  const { error: sessErr } = await admin.from("cashier_sessions").insert({
    business_id: bizId,
    token_hash: tokenHashHex,
    expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
  });
  assert.ifError(sessErr);

  // 1. Concurrent public claims for the same phone number (15 simultaneous requests, limit is 10/60s)
  const phoneClaims = await Promise.all(
    Array.from({ length: 15 }, () =>
      anon().rpc("claim_public_pass", { _slug: testSlug, _phone: "0554445555" }),
    ),
  );
  const succeededClaims = phoneClaims.filter((r) => !r.error);
  const throttledClaims = phoneClaims.filter((r) =>
    r.error?.message?.includes("Too many claim requests"),
  );
  assert.equal(
    succeededClaims.length,
    10,
    "Exactly 10 concurrent claims within limit should succeed",
  );
  assert.equal(throttledClaims.length, 5, "Remaining 5 concurrent claims must be throttled");

  const claimRows = succeededClaims.map((r) => (Array.isArray(r.data) ? r.data[0] : r.data));
  const createdRows = claimRows.filter((row) => row && row.is_resumed === false);
  const duplicateRows = claimRows.filter((row) => row && row.is_resumed === true);
  assert.equal(createdRows.length, 1, "Exactly 1 concurrent claim should create a new pass");
  assert.equal(duplicateRows.length, 9, "Remaining 9 succeeded claims must be duplicate-resumed");
  for (const dup of duplicateRows) {
    assert.equal(dup.pass_serial, null, "Duplicate response must not expose pass_serial");
    assert.equal(dup.pass_stamps, null, "Duplicate response must not expose pass_stamps");
    assert.equal(dup.pass_wallet_serial, null, "Duplicate response must not expose wallet_serial");
    assert.equal(dup.pass_access_token, null, "Duplicate response must not expose access_token");
  }

  const { count: createdCount } = await admin
    .from("pass_instances")
    .select("id", { count: "exact", head: true })
    .eq("business_id", bizId);
  assert.equal(createdCount, 1, "Concurrent claims for same phone must create exactly 1 pass");

  const { data: passRow } = await admin
    .from("pass_instances")
    .select("serial")
    .eq("business_id", bizId)
    .single();

  // 2. Concurrent identical idempotency key (10 simultaneous requests, +3 stamps)
  const idemKey = `conc-idem-${Date.now()}`;
  const idemResults = await Promise.all(
    Array.from({ length: 10 }, () =>
      anon().rpc("cashier_apply_action", {
        _slug: testSlug,
        _session_token: cashierToken,
        _serial: passRow.serial,
        _action: "stamp",
        _amount_sar: null,
        _count: 3,
        _idempotency_key: idemKey,
      }),
    ),
  );
  for (const r of idemResults) {
    assert.ifError(r.error);
    const row = Array.isArray(r.data) ? r.data[0] : r.data;
    assert.equal(row.pass_stamps, 4, "All concurrent retries must return 1 + 3 = 4 stamps");
  }

  // Verify actual persisted database state (not just HTTP responses)
  const { data: dbPassAfter, error: dbPassErr } = await admin
    .from("pass_instances")
    .select("stamps")
    .eq("business_id", bizId)
    .eq("serial", passRow.serial)
    .single();
  assert.ifError(dbPassErr);
  assert.equal(dbPassAfter.stamps, 4, "Database pass_instances.stamps must be exactly 4");

  const { count: txCount, error: txErr } = await admin
    .from("pass_transactions")
    .select("id", { count: "exact", head: true })
    .eq("business_id", bizId)
    .eq("idempotency_key", idemKey);
  assert.ifError(txErr);
  assert.equal(txCount, 1, "Database must contain exactly 1 transaction for idempotencyKey");

  // 3. Conflicting idempotency key payload
  const conflictRes = await anon().rpc("cashier_apply_action", {
    _slug: testSlug,
    _session_token: cashierToken,
    _serial: passRow.serial,
    _action: "stamp",
    _amount_sar: null,
    _count: 2,
    _idempotency_key: idemKey,
  });
  assert.ok(
    conflictRes.error?.message?.includes("Idempotency key conflict"),
    "Reusing key with different payload must be rejected",
  );

  console.log("PASS: Multi-session concurrency tests succeeded!");
} finally {
  if (bizId) {
    await admin.from("businesses").delete().eq("id", bizId);
  }
}
