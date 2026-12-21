import { createServerFn } from "@tanstack/react-start";
import { getRequestIP, getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
// @ts-expect-error Cloudflare supplies this runtime module to Pages Functions.
import { env } from "cloudflare:workers";
import {
  createServerSupabaseClient,
  createAdminSupabaseClient,
  createUserSupabaseClient,
  hasServiceRoleKey,
} from "@/lib/server-supabase";
import {
  buildBaselineWalletPassPayload,
  buildWalletPassPayload,
  type WalletPassState,
} from "@/lib/wallet-payload";
import {
  FREE_TIER_PRESETS,
  generateNumericPassCode,
  iconToEmoji,
  isProPlan,
  nearestFreeColorPreset,
  normalizeCashierLookupQuery,
  normalizePhoneNumber as normalizeCustomerPhoneTier,
  parsePassTemplateMeta,
  resolveRestaurantBranding,
  serializePassTemplateMeta,
  WALLET_COLOR_PRESETS,
} from "@/lib/wallet-tier";
import { generateStampStripDataUri } from "@/lib/strip-generator";
import { captureAppError } from "@/lib/observability";

// Caller-scoped throttle for anonymous guest claims (prevents bot floods while protecting legitimate users)
const anonClaimThrottle = new Map<string, number[]>();
const MAX_ANON_PER_WINDOW = 10;
const ANON_WINDOW_MS = 60_000;

function checkAnonClaimRateLimit(): boolean {
  try {
    const ip =
      getRequestIP({ xForwardedFor: true }) ??
      getRequestHeader("cf-connecting-ip") ??
      "anon_caller";
    const now = Date.now();
    const timestamps = anonClaimThrottle.get(ip) ?? [];
    const valid = timestamps.filter((t) => now - t < ANON_WINDOW_MS);
    if (valid.length >= MAX_ANON_PER_WINDOW) {
      return false;
    }
    valid.push(now);
    anonClaimThrottle.set(ip, valid);

    // Garbage collection on large cache
    if (anonClaimThrottle.size > 10_000) {
      for (const [key, times] of anonClaimThrottle.entries()) {
        if (times.every((t) => now - t >= ANON_WINDOW_MS)) {
          anonClaimThrottle.delete(key);
        }
      }
    }
    return true;
  } catch {
    return true; // Fail open to protect legitimate customer traffic
  }
}

function getPublicStripUrl(
  slug: string,
  stamps: number,
  target: number,
  brandColor?: string | null,
  accentColor?: string | null,
  stampIcon?: string | null,
  stripStyle?: string | null,
  designVersion?: number | null,
  finalStampIcon?: string | null,
): string | undefined {
  try {
    const host = getRequestHeader("x-forwarded-host") ?? getRequestHeader("host");
    const proto = getRequestHeader("x-forwarded-proto") ?? "https";
    if (!host || host.includes("localhost") || host.includes("127.0.0.1")) {
      return undefined;
    }
    const origin = `${proto}://${host}`;
    const params = new URLSearchParams({
      stamps: String(stamps),
      target: String(target),
      v: designVersion ? String(designVersion) : String(Date.now()),
    });
    if (brandColor) params.set("brand", brandColor);
    if (accentColor) params.set("accent", accentColor);
    if (stampIcon) params.set("icon", stampIcon);
    if (stripStyle) params.set("style", stripStyle);
    if (finalStampIcon) params.set("final", finalStampIcon);
    return `${origin}/api/strip/${encodeURIComponent(slug)}.png?${params.toString()}`;
  } catch {
    return undefined;
  }
}

async function walletFetch(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  retryCount = 0,
): Promise<{
  ok: boolean;
  status: number;
  error: string | null;
  data: unknown;
}> {
  const apiKey = env.WALLETWALLET_API_KEY ?? process.env["WALLETWALLET_API_KEY"];
  const apiUrl = env.WALLETWALLET_API_URL ?? process.env["WALLETWALLET_API_URL"];
  if (!apiKey || !apiUrl) {
    return {
      ok: false,
      status: 503,
      error: "WalletWallet server configuration is incomplete",
      data: null,
    };
  }

  const endpoint = `${apiUrl.replace(/\/$/, "")}${path}`;
  let res: Response | null = null;
  let text = "";
  let isNetworkError = false;

  try {
    res = await fetch(endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    text = await res.text();
  } catch {
    isNetworkError = true;
    console.error(`WalletWallet ${path} failed [network]`);
  }

  // 1-time automatic retry with 600ms delay on 429 rate limit, 5xx, or network failure
  if (retryCount < 1 && (isNetworkError || (res && (res.status === 429 || res.status >= 500)))) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return walletFetch(method, path, body, retryCount + 1);
  }

  if (isNetworkError || !res) {
    return {
      ok: false,
      status: 502,
      error: "WalletWallet request failed (network)",
      data: null,
    };
  }

  if (!res.ok) {
    let errorDetail = `WalletWallet request failed (${res.status})`;
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === "string") {
        errorDetail = parsed.error;
      } else if (parsed && typeof parsed.message === "string") {
        errorDetail = parsed.message;
      }
    } catch {
      if (text && text.length < 200) {
        errorDetail = text;
      }
    }
    console.error(`WalletWallet ${path} failed [${res.status}]: ${errorDetail}`);
    return {
      ok: false,
      status: res.status,
      error: errorDetail,
      data: null,
    };
  }
  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { ok: true, status: res.status, error: null, data };
}

async function recordWalletSyncOutcome(
  db: ReturnType<typeof createServerSupabaseClient>,
  passSerial: string,
  result: { ok: boolean; error: string | null },
): Promise<void> {
  try {
    await db
      .from("pass_instances")
      .update({
        wallet_sync_status: result.ok ? "synced" : "failed",
        wallet_sync_error: result.ok ? null : (result.error ?? "WalletWallet sync failed").slice(0, 500),
        ...(result.ok ? { wallet_synced_at: new Date().toISOString() } : {}),
      })
      .eq("serial", passSerial);
  } catch {
    // Non-blocking: never break user-facing response if sync status column update fails
  }
}

export function normalizePhoneNumber(raw: string | null | undefined): string | null {
  return normalizeCustomerPhoneTier(raw);
}

export const normalizeCustomerPhone = normalizePhoneNumber;

const publicBusinessSchema = z.object({
  slug: z.string().min(1).max(64),
});

const BUSINESS_BRANDING_COLUMNS =
  "id,slug,name_ar,name_en,logo_url,brand_color,accent_color,program_type,offer_ar,offer_en,target_stamps,sar_per_point,points_per_reward,custom_domain,template_id,status,design_version";

type BusinessBrandingRow = {
  id?: string | null | undefined;
  slug?: string | null | undefined;
  name?: string | null | undefined;
  name_ar?: string | null | undefined;
  name_en?: string | null | undefined;
  logo_url?: string | null | undefined;
  brand_color?: string | null | undefined;
  accent_color?: string | null | undefined;
  program_type?: string | null | undefined;
  offer_ar?: string | null | undefined;
  offer_en?: string | null | undefined;
  target_stamps?: number | null | undefined;
  stamps_required?: number | null | undefined;
  sar_per_point?: number | null | undefined;
  points_per_reward?: number | null | undefined;
  custom_domain?: string | null | undefined;
  template_id?: string | null | undefined;
  status?: string | null | undefined;
  design_version?: number | null | undefined;
};

/**
 * Fetches full restaurant branding directly via service-role admin client first so RLS
 * never hides template_id or brand_color, falling back to get_public_business_by_slug RPC.
 */
async function fetchBusinessRowBySlug(
  db: ReturnType<typeof createServerSupabaseClient>,
  anonClient: ReturnType<typeof createServerSupabaseClient>,
  slug: string,
): Promise<BusinessBrandingRow | null> {
  const cleanSlug = slug.toLowerCase().trim();
  let biz: BusinessBrandingRow | null = null;

  if (hasServiceRoleKey()) {
    try {
      const { data: row } = await db
        .from("businesses")
        .select(BUSINESS_BRANDING_COLUMNS)
        .eq("slug", cleanSlug)
        .eq("status", "active")
        .maybeSingle();
      if (row) {
        biz = row as BusinessBrandingRow;
      }
    } catch {
      // Fall back to SECURITY DEFINER RPC below
    }
  }

  if (!biz || !biz.template_id || !biz.brand_color) {
    try {
      const { data: rpcRow } = await anonClient
        .rpc("get_public_business_by_slug", { _slug: cleanSlug })
        .maybeSingle();
      if (rpcRow) {
        const r = rpcRow as BusinessBrandingRow;
        biz = {
          ...biz,
          id: r.id ?? biz?.id ?? null,
          slug: r.slug ?? biz?.slug ?? cleanSlug,
          name: r.name ?? (biz ? biz.name_en || biz.name_ar || biz.slug : null),
          name_ar: r.name_ar ?? biz?.name_ar ?? null,
          name_en: r.name_en ?? biz?.name_en ?? null,
          logo_url: r.logo_url ?? biz?.logo_url ?? null,
          brand_color: r.brand_color ?? biz?.brand_color ?? null,
          accent_color: r.accent_color ?? biz?.accent_color ?? null,
          program_type: r.program_type ?? biz?.program_type ?? null,
          offer_ar: r.offer_ar ?? biz?.offer_ar ?? null,
          offer_en: r.offer_en ?? biz?.offer_en ?? null,
          target_stamps: r.target_stamps ?? r.stamps_required ?? biz?.target_stamps ?? null,
          sar_per_point: r.sar_per_point ?? biz?.sar_per_point ?? null,
          points_per_reward: r.points_per_reward ?? biz?.points_per_reward ?? null,
          template_id: r.template_id ?? biz?.template_id ?? null,
        };
      }
    } catch {
      // RPC fallback
    }
  }

  return biz;
}

export const getPublicBusinessBySlug = createServerFn({ method: "GET" })
  .validator((d: unknown) => publicBusinessSchema.parse(d))
  .handler(async ({ data }) => {
    const admin = createAdminSupabaseClient();
    const supabase = createServerSupabaseClient();
    const db = admin ?? supabase;
    const cleanSlug = data.slug.toLowerCase().trim();

    const biz = await fetchBusinessRowBySlug(db, supabase, cleanSlug);

    if (!biz) {
      return {
        ok: false as const,
        error: "Business not found or inactive",
        business: null,
      };
    }

    const rawTemplateId =
      biz.template_id ?? (biz.custom_domain?.startsWith("tpl_") ? biz.custom_domain : null);
    const targetStamps = Number(biz.target_stamps || biz.stamps_required || 8);
    const offerAr = biz.offer_ar || "";
    const offerEn = biz.offer_en || "";
    const nameAr = biz.name_ar || "";
    const nameEn = biz.name_en || "";
    const computedName = biz.name || nameEn || nameAr || cleanSlug;

    const branding = resolveRestaurantBranding({
      brandColor: biz.brand_color ?? null,
      accentColor: biz.accent_color ?? null,
      templateId: rawTemplateId,
      offerEn,
      offerAr,
      nameEn,
      nameAr,
    });

    return {
      ok: true as const,
      error: null,
      business: {
        id: biz.id || "",
        name: computedName,
        name_ar: nameAr,
        name_en: nameEn,
        slug: biz.slug || cleanSlug,
        offer_ar: offerAr,
        offer_en: offerEn,
        target_stamps: targetStamps,
        stamps_required: targetStamps,
        brand_color: branding.brandHex,
        accent_color: branding.accentHex,
        logo_url: biz.logo_url || null,
        template_id: rawTemplateId,
        program_type: biz.program_type || "stamp",
        templateMeta: {
          baseId: rawTemplateId || "blank",
          stampIcon: branding.stampIcon,
          stampEmoji: branding.stampEmoji,
          finalStampIcon: branding.finalStampIcon,
          stripStyle: branding.stripStyle,
          colorPreset: branding.colorPreset,
          tierMode: branding.tierMode,
          accentHex: branding.accentHex,
          brandHex: branding.brandHex,
        },
      },
    };
  });

const refreshPassSchema = z.object({
  slug: z.string().min(1).max(64),
  passSerial: z.string().min(1).max(128),
  accessToken: z.string().min(16).max(128),
});

const publicRefreshThrottle = new Map<string, number[]>();
function checkPublicRefreshRateLimit(): boolean {
  try {
    const ip =
      getRequestIP({ xForwardedFor: true }) ??
      getRequestHeader("cf-connecting-ip") ??
      "anon_caller";
    const now = Date.now();
    const timestamps = publicRefreshThrottle.get(ip) ?? [];
    const valid = timestamps.filter((t) => now - t < 60_000);
    if (valid.length >= 30) return false;
    valid.push(now);
    publicRefreshThrottle.set(ip, valid);
    if (publicRefreshThrottle.size > 10_000) {
      for (const [k, v] of publicRefreshThrottle.entries()) {
        if (v.every((t) => now - t >= 60_000)) publicRefreshThrottle.delete(k);
      }
    }
    return true;
  } catch {
    return true;
  }
}

export const refreshCustomerPassStatus = createServerFn({ method: "POST" })
  .validator((d: unknown) => refreshPassSchema.parse(d))
  .handler(async ({ data }) => {
    if (!checkPublicRefreshRateLimit()) {
      return {
        ok: false as const,
        error: "Too many refresh requests. Please wait a moment.",
        currentStamps: 0,
        stampsRequired: 8,
        rewardUnlocked: false,
        pkpassUrl: null,
        updatedAt: null,
        programType: "stamp",
        points: 0,
      };
    }

    const admin = createAdminSupabaseClient();
    const supabase = createServerSupabaseClient();
    const db = admin ?? supabase;

    const cleanSerial = data.passSerial.trim();
    const cleanSlug = data.slug.toLowerCase().trim();

    try {
      const { data: passRow, error } = await db
        .rpc("get_public_pass_status", {
          _slug: cleanSlug,
          _serial: cleanSerial,
          _access_token: data.accessToken.trim(),
        })
        .maybeSingle();

      if (error || !passRow) {
        return {
          ok: false as const,
          error: "Pass not found",
          currentStamps: 0,
          stampsRequired: 8,
          rewardUnlocked: false,
          pkpassUrl: null,
          updatedAt: null,
          programType: "stamp",
          points: 0,
        };
      }

      const row = passRow as {
        pass_serial: string;
        program_type: "stamp" | "points" | "coupon_morph";
        stamps: number;
        points: number;
        morphed: boolean;
        target_stamps: number;
        last_visit_at: string | null;
        created_at: string | null;
      };

      const stampsRequired = Number(row.target_stamps || 8);
      const currentStamps = row.stamps ?? 0;
      const rewardUnlocked = currentStamps >= stampsRequired;

      return {
        ok: true as const,
        error: null,
        passSerial: row.pass_serial,
        currentStamps,
        stampsRequired,
        rewardUnlocked,
        pkpassUrl: null as string | null,
        updatedAt: row.last_visit_at || row.created_at || new Date().toISOString(),
        programType: row.program_type,
        points: row.points ?? 0,
      };
    } catch (err) {
      return {
        ok: false as const,
        error: err instanceof Error ? err.message : "Failed to refresh balance",
        currentStamps: 0,
        stampsRequired: 8,
        rewardUnlocked: false,
        pkpassUrl: null,
        updatedAt: null,
        programType: "stamp",
        points: 0,
      };
    }
  });

const createPassSchema = z.object({
  slug: z.string().min(1).max(64),
  phone: z.string().trim().max(40).optional().nullable(),
  customerName: z.string().trim().max(100).optional().nullable(),
  preferredLang: z.enum(["en", "ar"]).optional(),
  brandColor: z.string().optional().nullable(),
  accentColor: z.string().optional().nullable(),
  templateId: z.string().optional().nullable(),
  offerAr: z.string().optional().nullable(),
  offerEn: z.string().optional().nullable(),
});

export const createWalletPass = createServerFn({ method: "POST" })
  .validator((d: unknown) => createPassSchema.parse(d))
  .handler(async ({ data }) => {
    const admin = createAdminSupabaseClient();
    const supabase = createServerSupabaseClient();
    const db = admin ?? supabase;
    const cleanPhone = normalizePhoneNumber(data.phone);

    // Edge-layer rate limit for all public claims (DB-backed public_claim_throttle is authoritative)
    if (!checkAnonClaimRateLimit()) {
      captureAppError("CUSTOMER", new Error("Public claim rate limit exceeded for caller"), {
        slug: data.slug,
        operation: "claim_public_pass",
      });
      throw new Error("Too many pass requests from this device. Please wait a moment.");
    }

    const preferredLang = data.preferredLang === "ar" ? "ar" : "en";
    let { data: claimData, error: claimError } = await db
      .rpc("claim_public_pass_with_lang", {
        _slug: data.slug,
        _phone: cleanPhone,
        _preferred_lang: preferredLang,
      })
      .single();

    if (claimError && /claim_public_pass_with_lang/i.test(claimError.message)) {
      const fallback = await db
        .rpc("claim_public_pass", {
          _slug: data.slug,
          _phone: cleanPhone,
        })
        .single();
      claimData = fallback.data;
      claimError = fallback.error;
    }

    if (claimError) {
      captureAppError("CUSTOMER", claimError, { slug: data.slug, operation: "claim_public_pass" });
      throw new Error(claimError.message);
    }
    const claim = claimData as {
      pass_serial: string | null;
      pass_program_type: "stamp" | "points" | "coupon_morph";
      business_name: string;
      business_offer: string;
      business_target_stamps: number;
      business_sar_per_point: number;
      business_points_per_reward: number;
      pass_stamps: number | null;
      pass_points: number | null;
      pass_morphed: boolean | null;
      pass_wallet_serial: string | null;
      is_resumed: boolean;
      pass_access_token: string | null;
    } | null;
    if (!claim) throw new Error("Pass registration returned no result");

    const isReturning = Boolean(claim.is_resumed);
    if (isReturning || !claim.pass_serial) {
      // Duplicate phone enrollment: do NOT expose existing serial, balance, or WalletWallet link.
      return {
        ok: true,
        error: null as string | null,
        passSerial: null as string | null,
        passAccessToken: null as string | null,
        currentStamps: 0,
        stampsRequired: claim.business_target_stamps || 8,
        isReturning: true,
        customerName: null,
        customerPhone: null,
        pkpassUrl: null as string | null,
        rewardUnlocked: false,
        offerAr: "",
        offerEn: "",
        templateMeta: null,
        appleUrl: null as string | null,
        googleUrl: null as string | null,
        isResumed: true,
        alreadyEnrolled: true,
        programType: claim.pass_program_type,
        stamps: 0,
        points: 0,
        morphed: false,
        targetStamps: claim.business_target_stamps || 8,
        sarPerPoint: claim.business_sar_per_point,
        pointsPerReward: claim.business_points_per_reward,
      };
    }

    let effectiveSerial = claim.pass_serial;

    // Query business visual branding directly via admin client first so RLS never hides template_id/brand_color
    const biz = await fetchBusinessRowBySlug(db, supabase, data.slug);

    // Fallback numeric PP-XXXXX generation only if an older DB migration did not assign one
    if (!isReturning && !effectiveSerial.startsWith("PP-") && admin) {
      try {
        let existingPassCount = 0;
        if (biz?.id) {
          const { count } = await db
            .from("pass_instances")
            .select("id", { count: "exact", head: true })
            .eq("business_id", biz.id);
          existingPassCount = count ?? 0;
        }

        let chosenSerial: string | null = null;
        const forceSixDigits = existingPassCount >= 90_000;

        // Try up to 12 attempts to generate a unique 5-digit PP-XXXXX code
        for (let attempt = 0; attempt < 12; attempt++) {
          const candidate = generateNumericPassCode(existingPassCount, forceSixDigits);
          const { data: existing } = await db
            .from("pass_instances")
            .select("id")
            .eq("serial", candidate)
            .maybeSingle();

          if (!existing) {
            chosenSerial = candidate;
            break;
          }
        }

        // If all 12 5-digit attempts collided (or at 90k capacity), scale to 6 digits
        if (!chosenSerial) {
          for (let attempt = 0; attempt < 12; attempt++) {
            const candidate = generateNumericPassCode(existingPassCount, true);
            const { data: existing } = await db
              .from("pass_instances")
              .select("id")
              .eq("serial", candidate)
              .maybeSingle();

            if (!existing) {
              chosenSerial = candidate;
              break;
            }
          }
        }

        if (chosenSerial) {
          const { error: updateErr } = await db
            .from("pass_instances")
            .update({ serial: chosenSerial })
            .eq("serial", claim.pass_serial);
          if (!updateErr) {
            effectiveSerial = chosenSerial;
          }
        }
      } catch (err) {
        console.warn("Could not generate 5-digit numeric pass code:", err);
      }
    }

    // Blend server & client-passed branding attributes (DB row always wins)
    const effectiveBrandColor = biz?.brand_color || data.brandColor || null;
    const effectiveAccentColor = biz?.accent_color || data.accentColor || null;
    const rawTemplateId: string | null =
      biz?.template_id ||
      data.templateId ||
      (biz?.custom_domain?.startsWith("tpl_") ? biz.custom_domain : null);

    const passOffer =
      biz?.offer_en ||
      biz?.offer_ar ||
      data.offerEn ||
      data.offerAr ||
      claim.business_offer ||
      "Special Reward";

    const branding = resolveRestaurantBranding({
      brandColor: effectiveBrandColor,
      accentColor: effectiveAccentColor,
      templateId: rawTemplateId,
      offerEn: passOffer,
      offerAr: biz?.offer_ar || data.offerAr,
      nameEn: biz?.name_en || claim.business_name,
      nameAr: biz?.name_ar,
    });

    const targetStamps = Number(biz?.target_stamps || claim.business_target_stamps || 8);
    const isStampCard =
      claim.pass_program_type === "stamp" || claim.pass_program_type === "coupon_morph";
    // Welcome stamp (1/N) is atomically granted on creation inside claim_public_pass;
    // existing resumed passes preserve their exact balance (including 0 after redemption).
    const currentStamps = claim.pass_stamps ?? 0;

    const icon = branding.stampIcon;

    let stripDataUri: string | undefined;
    let stripUrl: string | undefined;
    if (isStampCard && branding.tierMode === "pro") {
      try {
        stripUrl = getPublicStripUrl(
          data.slug,
          currentStamps,
          targetStamps,
          branding.brandHex,
          branding.accentHex,
          icon,
          branding.stripStyle,
          biz?.design_version ?? 1,
          branding.finalStampIcon,
        );
        if (!stripUrl) {
          stripDataUri = generateStampStripDataUri({
            targetStamps,
            stamps: currentStamps,
            brandColor: branding.brandHex,
            accentColor: branding.accentHex,
            stampIcon: icon,
            finalStampIcon: branding.finalStampIcon,
            stripStyle: branding.stripStyle,
          });
        }
      } catch (stripErr) {
        captureAppError("CUSTOMER", stripErr, {
          slug: data.slug,
          operation: "strip_generation_create",
        });
      }
    }

    // Build payload using actual loyalty state (never 0 if resumed)
    const passState: WalletPassState = {
      serial: effectiveSerial,
      businessName:
        preferredLang === "ar"
          ? biz?.name_ar || claim.business_name
          : biz?.name_en || claim.business_name,
      offer: passOffer,
      offerAr: biz?.offer_ar || data.offerAr || null,
      preferredLang,
      allowGeoAlerts: true,
      programType: claim.pass_program_type,
      stamps: currentStamps,
      points: claim.pass_points ?? 0,
      morphed: claim.pass_morphed ?? false,
      targetStamps,
      brandColor: branding.brandHex,
      accentColor: branding.accentHex,
      stripUrl,
      stripDataUri,
      logoUrl: biz?.logo_url,
      stampIcon: icon,
      finalStampIcon: branding.finalStampIcon,
      colorPreset: branding.colorPreset,
      stripStyle: branding.stripStyle,
      tierMode: branding.tierMode,
    };

    let result: {
      ok: boolean;
      status: number;
      error: string | null;
      data: unknown;
    };

    if (claim.pass_wallet_serial) {
      // Existing attached wallet: update WalletWallet pass via PUT and provide active download links
      result = await walletFetch(
        "PUT",
        `/passes/${encodeURIComponent(claim.pass_wallet_serial)}`,
        buildWalletPassPayload(passState),
      );
      if (
        !result.ok &&
        (result.status === 400 ||
          result.status === 403 ||
          result.error?.toLowerCase().includes("pro") ||
          result.error?.toLowerCase().includes("plan"))
      ) {
        result = await walletFetch(
          "PUT",
          `/passes/${encodeURIComponent(claim.pass_wallet_serial)}`,
          buildBaselineWalletPassPayload(passState),
        );
      }
    } else {
      // Fresh pass: create in WalletWallet via POST
      result = await walletFetch("POST", "/passes", buildWalletPassPayload(passState));
      if (
        !result.ok &&
        (result.status === 400 ||
          result.status === 403 ||
          result.error?.toLowerCase().includes("pro") ||
          result.error?.toLowerCase().includes("plan"))
      ) {
        console.warn(
          "WalletWallet rich pass rejected, falling back to baseline payload:",
          result.error,
        );
        result = await walletFetch("POST", "/passes", buildBaselineWalletPassPayload(passState));
      }
    }

    const rewardUnlocked = currentStamps >= targetStamps;

    if (!result.ok) {
      // Graceful fallback so the claim flow stays usable while credentials pend or in offline/dev mode
      return {
        ok: true,
        walletError: result.error,
        error: null as string | null,
        passSerial: effectiveSerial,
        passAccessToken: claim.pass_access_token ?? null,
        currentStamps,
        stampsRequired: targetStamps,
        isReturning,
        customerName: data.customerName || null,
        customerPhone: cleanPhone,
        pkpassUrl: null as string | null,
        rewardUnlocked,
        offerAr: biz?.offer_ar || data.offerAr || "",
        offerEn: biz?.offer_en || data.offerEn || "",
        templateMeta: {
          baseId: rawTemplateId || "blank",
          stampIcon: branding.stampIcon,
          stampEmoji: branding.stampEmoji,
          finalStampIcon: branding.finalStampIcon,
          stripStyle: branding.stripStyle,
          colorPreset: branding.colorPreset,
          tierMode: branding.tierMode,
          accentHex: branding.accentHex,
          brandHex: branding.brandHex,
        },
        appleUrl: null as string | null,
        googleUrl: null as string | null,
        isResumed: isReturning,
        alreadyEnrolled: false,
        programType: claim.pass_program_type,
        stamps: currentStamps,
        points: claim.pass_points ?? 0,
        morphed: claim.pass_morphed ?? false,
        targetStamps,
        sarPerPoint: claim.business_sar_per_point,
        pointsPerReward: claim.business_points_per_reward,
      };
    }

    const payload = result.data as {
      serialNumber?: string;
      googleSaveUrl?: string;
      shareUrl?: string;
    } | null;

    if (!claim.pass_wallet_serial && payload?.serialNumber) {
      const { error: attachError } = await db.rpc("attach_wallet_serial", {
        _pass_serial: effectiveSerial,
        _wallet_serial: payload.serialNumber,
      });
      if (attachError) {
        try {
          await db
            .from("pass_instances")
            .update({ wallet_serial: payload.serialNumber })
            .eq("serial", effectiveSerial);
        } catch {
          // ignore
        }
      }
    }

    const shareUrl =
      payload?.shareUrl ||
      (claim.pass_wallet_serial ? `https://walletwallet.dev/p/${claim.pass_wallet_serial}` : null);
    const googleUrl = payload?.googleSaveUrl ?? shareUrl;

    return {
      ok: true,
      error: null as string | null,
      passSerial: effectiveSerial,
      passAccessToken: claim.pass_access_token ?? null,
      currentStamps,
      stampsRequired: targetStamps,
      isReturning,
      customerName: data.customerName || null,
      customerPhone: cleanPhone,
      pkpassUrl: shareUrl,
      rewardUnlocked,
      offerAr: biz?.offer_ar || data.offerAr || "",
      offerEn: biz?.offer_en || data.offerEn || "",
      templateMeta: {
        baseId: rawTemplateId || "blank",
        stampIcon: branding.stampIcon,
        stampEmoji: branding.stampEmoji,
        finalStampIcon: branding.finalStampIcon,
        stripStyle: branding.stripStyle,
        colorPreset: branding.colorPreset,
        tierMode: branding.tierMode,
        accentHex: branding.accentHex,
        brandHex: branding.brandHex,
      },
      appleUrl: shareUrl,
      googleUrl,
      isResumed: isReturning,
      alreadyEnrolled: false,
      programType: claim.pass_program_type,
      stamps: currentStamps,
      points: claim.pass_points ?? 0,
      morphed: claim.pass_morphed ?? false,
      targetStamps,
      sarPerPoint: claim.business_sar_per_point,
      pointsPerReward: claim.business_points_per_reward,
    };
  });

export const claimCustomerPass = createWalletPass;

// Accepts both 48-char hex tokens (cashier_unlock_by_staff_pin, 24 random bytes)
// and 64-char hex tokens (cashier_unlock, 32 random bytes).
export const CASHIER_SESSION_RE = /^[a-f0-9]{48,64}$/;
const cashierSessionSchema = z
  .string()
  .regex(CASHIER_SESSION_RE, "Valid cashier session is required");

const updatePassSchema = z.object({
  slug: z.string().min(1).max(64),
  cashierSession: cashierSessionSchema,
  serial: z.string().min(1).max(128),
  action: z.enum(["stamp", "points", "redeem"]),
  amountSar: z.number().finite().positive().max(100000).optional(),
  count: z.number().int().min(1).max(20).optional(),
  idempotencyKey: z.string().min(8).max(128),
  templateId: z.string().optional().nullable(),
  brandColor: z.string().optional().nullable(),
  accentColor: z.string().optional().nullable(),
  businessName: z.string().optional().nullable(),
  offerText: z.string().optional().nullable(),
  customerName: z.string().optional().nullable(),
});

type CashierActionState = {
  wallet_serial: string | null;
  pass_serial: string;
  pass_program_type: "stamp" | "points" | "coupon_morph";
  pass_stamps: number;
  pass_points: number;
  pass_morphed: boolean;
  business_name: string;
  business_offer: string;
  business_target_stamps: number;
  business_sar_per_point?: number;
  ledger_id?: string | null;
  unlocked_rewards_count?: number;
  upgraded_to_latest?: boolean;
  offer_version?: number;
  offer_title_en?: string | null;
  offer_title_ar?: string | null;
  preferred_lang?: "en" | "ar" | null;
  allow_geo_alerts?: boolean | null;
};

export const updateWalletPass = createServerFn({ method: "POST" })
  .validator((d: unknown) => updatePassSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const admin = createAdminSupabaseClient();
    const dbClient = admin ?? supabase;
    const repeatCount = data.action === "stamp" ? Math.min(20, Math.max(1, data.count ?? 1)) : 1;
    const idempotencyKey = data.idempotencyKey;

    const { data: stepData, error: actionError } = await supabase
      .rpc("cashier_apply_action", {
        _slug: data.slug,
        _session_token: data.cashierSession,
        _serial: data.serial,
        _action: data.action,
        _amount_sar: data.amountSar ?? null,
        _count: repeatCount,
        _idempotency_key: idempotencyKey,
      })
      .single();

    const actionData = stepData as CashierActionState | null;

    if (actionError || !actionData) {
      const sessionExpired = actionError?.message === "Cashier session invalid or expired";
      return {
        ok: false as const,
        recorded: false as const,
        sessionExpired,
        error: sessionExpired
          ? "Cashier session expired. Unlock the terminal again."
          : (actionError?.message ?? "Failed to apply loyalty action"),
      };
    }

    const state: CashierActionState = actionData;

    let walletSerial = state?.wallet_serial;
    if (!walletSerial && admin && state?.pass_serial) {
      try {
        const { data: pInst } = await admin
          .from("pass_instances")
          .select("wallet_serial")
          .eq("serial", state.pass_serial)
          .maybeSingle();
        if (pInst?.wallet_serial) {
          walletSerial = pInst.wallet_serial;
        }
      } catch {
        // Fallback
      }
    }

    if (!walletSerial) {
      return {
        ok: false as const,
        recorded: true as const,
        sessionExpired: false as const,
        error: "Wallet pass is not attached",
        stamps: state?.pass_stamps,
        points: state?.pass_points,
        morphed: state?.pass_morphed,
        programType: state?.pass_program_type,
        targetStamps: state?.business_target_stamps,
        walletSync: { synced: false, status: 404, error: "Wallet pass is not attached" },
      };
    }

    // Query business visual branding directly via admin client first so RLS never hides template_id/brand_color
    const biz = await fetchBusinessRowBySlug(dbClient, supabase, data.slug);

    // Blend server & client-forwarded branding attributes (DB row always wins)
    const effectiveBrandColor = biz?.brand_color || data.brandColor || null;
    const effectiveAccentColor = biz?.accent_color || data.accentColor || null;
    const rawTemplateId: string | null =
      biz?.template_id ||
      data.templateId ||
      (biz?.custom_domain?.startsWith("tpl_") ? biz.custom_domain : null);

    const targetStamps = Number(state.business_target_stamps || biz?.target_stamps || 8);
    const currentStamps = state.pass_stamps ?? 0;
    const isStampCard =
      state.pass_program_type === "stamp" || state.pass_program_type === "coupon_morph";
    const passLang: "en" | "ar" = state.preferred_lang === "ar" ? "ar" : "en";

    const passBusinessName =
      passLang === "ar"
        ? biz?.name_ar || biz?.name_en || data.businessName || state.business_name || "Loyalty Pass"
        : biz?.name_en ||
          biz?.name_ar ||
          data.businessName ||
          state.business_name ||
          "Loyalty Pass";

    const passOfferEn =
      state.offer_title_en ||
      biz?.offer_en ||
      data.offerText ||
      state.business_offer ||
      "Special Reward";
    const passOfferAr = state.offer_title_ar || biz?.offer_ar || null;
    const passOffer = passLang === "ar" ? passOfferAr || passOfferEn : passOfferEn;

    const parsedMeta = parsePassTemplateMeta(rawTemplateId, effectiveBrandColor);
    const branding = resolveRestaurantBranding({
      brandColor: effectiveBrandColor,
      accentColor: effectiveAccentColor,
      templateId: rawTemplateId,
      offerEn: biz?.offer_en || passOffer,
      offerAr: biz?.offer_ar,
      nameEn: biz?.name_en || state.business_name,
      nameAr: biz?.name_ar,
    });
    const templateMeta = {
      ...parsedMeta,
      stampIcon: branding.stampIcon,
      colorPreset: branding.colorPreset,
      stripStyle: branding.stripStyle,
      tierMode: branding.tierMode,
    };
    const icon = branding.stampIcon;

    let stripDataUri: string | undefined;
    let stripUrl: string | undefined;
    if (isStampCard && branding.tierMode === "pro") {
      try {
        stripUrl = getPublicStripUrl(
          data.slug,
          currentStamps,
          targetStamps,
          branding.brandHex,
          branding.accentHex,
          icon,
          branding.stripStyle,
          biz?.design_version ?? 1,
          branding.finalStampIcon,
        );
        if (!stripUrl) {
          stripDataUri = generateStampStripDataUri({
            targetStamps,
            stamps: currentStamps,
            brandColor: branding.brandHex,
            accentColor: branding.accentHex,
            stampIcon: icon,
            finalStampIcon: branding.finalStampIcon,
            stripStyle: branding.stripStyle,
          });
        }
      } catch (stripErr) {
        captureAppError("CUSTOMER", stripErr, {
          slug: data.slug,
          operation: "strip_generation_update",
        });
      }
    }

    const emoji = branding.stampEmoji;
    let notificationText: string;
    if (data.action === "redeem") {
      notificationText = `🎁 Reward redeemed: ${passOffer}`;
    } else if (data.action === "points") {
      notificationText = `⭐ Points updated! Balance: ${state.pass_points} PTS`;
    } else {
      if (currentStamps >= targetStamps) {
        notificationText = `🎉 Reward unlocked: ${passOffer} (${currentStamps}/${targetStamps})`;
      } else {
        const addedCount = Math.min(20, Math.max(1, data.count ?? 1));
        notificationText = `${emoji} +${addedCount} stamp${addedCount > 1 ? "s" : ""} added! (${currentStamps}/${targetStamps})`;
      }
    }

    const passState: WalletPassState = {
      serial: state.pass_serial,
      businessName: passBusinessName,
      offer: passOfferEn,
      offerAr: passOfferAr,
      preferredLang: passLang,
      unlockedRewardsCount: state.unlocked_rewards_count ?? 0,
      allowGeoAlerts: state.allow_geo_alerts ?? true,
      programType: state.pass_program_type,
      stamps: currentStamps,
      points: state.pass_points,
      morphed: state.pass_morphed,
      targetStamps,
      brandColor: branding.brandHex,
      accentColor: branding.accentHex,
      stripUrl,
      stripDataUri,
      logoUrl: biz?.logo_url,
      stampIcon: icon,
      finalStampIcon: branding.finalStampIcon,
      colorPreset: branding.colorPreset,
      stripStyle: branding.stripStyle,
      tierMode: branding.tierMode,
      notification: notificationText,
    };

    let result = await walletFetch(
      "PUT",
      `/passes/${encodeURIComponent(walletSerial)}`,
      buildWalletPassPayload(passState),
    );

    if (
      !result.ok &&
      (result.status === 400 ||
        result.status === 403 ||
        result.error?.toLowerCase().includes("pro") ||
        result.error?.toLowerCase().includes("plan"))
    ) {
      result = await walletFetch(
        "PUT",
        `/passes/${encodeURIComponent(walletSerial)}`,
        buildBaselineWalletPassPayload(passState),
      );
    }

    await recordWalletSyncOutcome(dbClient, state.pass_serial, result);

    const walletSync = {
      synced: result.ok,
      status: result.status,
      ...(result.error ? { error: result.error } : {}),
    };

    return {
      ok: result.ok,
      recorded: true as const,
      sessionExpired: false as const,
      error: result.error,
      stamps: state.pass_stamps,
      points: state.pass_points,
      morphed: state.pass_morphed,
      programType: state.pass_program_type,
      targetStamps,
      templateMeta,
      businessOffer: passOffer,
      offerTitleEn: passOfferEn,
      offerTitleAr: passOfferAr,
      ledgerId: state.ledger_id ?? null,
      unlockedRewardsCount: state.unlocked_rewards_count ?? 0,
      upgradedToLatest: Boolean(state.upgraded_to_latest),
      offerVersion: state.offer_version ?? 1,
      walletUpdated: result.ok,
      walletSync,
    };
  });

function normalizeScannedQuery(raw: string): string {
  return normalizeCashierLookupQuery(raw).normalized;
}

const lookupCustomerSchema = z.object({
  slug: z.string().min(1).max(64),
  query: z.string().min(1).max(256),
  cashierSession: cashierSessionSchema,
});

export const lookupCustomerPass = createServerFn({ method: "POST" })
  .validator((d: unknown) => lookupCustomerSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const { normalized: cleanQuery } = normalizeCashierLookupQuery(data.query);

    const { data: rpcPass, error: rpcError } = await supabase
      .rpc("cashier_lookup_pass", {
        _slug: data.slug,
        _query: cleanQuery,
        _session_token: data.cashierSession,
      })
      .maybeSingle();

    if (rpcError) {
      const sessionExpired = /Cashier session invalid or expired/i.test(rpcError.message);
      return {
        ok: false as const,
        found: false as const,
        sessionExpired,
        error: sessionExpired
          ? "Cashier session expired. Unlock the terminal again."
          : rpcError.message,
        serial: cleanQuery,
        phone: null,
        stamps: 0,
        points: 0,
        targetStamps: 8,
        programType: "stamp" as const,
        morphed: false,
        offer: "",
        customerName: "Loyalty Member",
        rewardsRedeemed: 0,
        totalStamps: 0,
        isNew: false,
      };
    }

    if (rpcPass) {
      const p = rpcPass as Record<string, unknown>;
      const currentStamps = (p["pass_stamps"] as number) ?? 0;
      const unlockedRewardsRaw = Array.isArray(p["unlocked_rewards"])
        ? (p["unlocked_rewards"] as Array<{
            id: string;
            offer_version_id: string;
            reward_title_snapshot_en: string;
            reward_title_snapshot_ar: string | null;
            unlocked_at: string;
            offer_version: number | null;
          }>)
        : [];
      return {
        ok: true as const,
        found: true as const,
        sessionExpired: false as const,
        error: null,
        passInstanceId: (p["pass_instance_id"] as string) || null,
        serial: (p["pass_serial"] as string) || cleanQuery,
        phone: (p["customer_phone"] as string) || null,
        stamps: currentStamps,
        points: (p["pass_points"] as number) ?? 0,
        targetStamps: (p["business_target_stamps"] as number) || 8,
        programType: (p["program_type"] as "stamp" | "points" | "coupon_morph") || "stamp",
        morphed: Boolean(p["pass_morphed"]),
        offer: (p["business_offer"] as string) || "Special Reward",
        offerTitleEn:
          (p["offer_title_en"] as string) || (p["business_offer"] as string) || "Special Reward",
        offerTitleAr: (p["offer_title_ar"] as string) || null,
        offerVersion: (p["offer_version"] as number) || 1,
        isLegacyOffer: Boolean(p["is_legacy_offer"]),
        currentOfferVersion: (p["current_offer_version"] as number) || 1,
        currentOfferTargetStamps: (p["current_offer_target_stamps"] as number) || 8,
        currentOfferTitleEn: (p["current_offer_title_en"] as string) || "",
        currentOfferTitleAr: (p["current_offer_title_ar"] as string) || null,
        unlockedRewardsCount: (p["unlocked_rewards_count"] as number) || 0,
        unlockedRewards: unlockedRewardsRaw,
        allowGeoAlerts: p["allow_geo_alerts"] !== false,
        preferredLang: ((p["preferred_lang"] as string) === "ar" ? "ar" : "en") as "en" | "ar",
        walletAttached: Boolean(p["wallet_attached"]),
        lastUndoableLedgerId: (p["last_undoable_ledger_id"] as string) || null,
        lastUndoableEventType: (p["last_undoable_event_type"] as string) || null,
        lastUndoableAt: (p["last_undoable_at"] as string) || null,
        customerName:
          (p["customer_name"] as string) ||
          (p["customer_phone"]
            ? `Customer (${String(p["customer_phone"]).slice(-4)})`
            : "Loyalty Member"),
        rewardsRedeemed: (p["rewards_redeemed"] as number) || 0,
        totalStamps: (p["total_stamps"] as number) || currentStamps,
        isNew: false,
      };
    }

    return {
      ok: true as const,
      found: false as const,
      sessionExpired: false as const,
      error: null,
      serial: cleanQuery,
      phone: null,
      stamps: 0,
      points: 0,
      targetStamps: 8,
      programType: "stamp" as const,
      morphed: false,
      offer: "",
      customerName: "Loyalty Member",
      rewardsRedeemed: 0,
      totalStamps: 0,
      isNew: false,
    };
  });

const unlockTerminalSchema = z.object({
  slug: z.string().min(1).max(64),
  cashierName: z.string().trim().min(1).max(100),
  pin: z.string().regex(/^[0-9]{4}$/),
  deviceName: z.string().max(120).optional().nullable(),
});

export const unlockCashierTerminal = createServerFn({ method: "POST" })
  .validator((d: unknown) => unlockTerminalSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const cleanSlug = data.slug.trim().toLowerCase();
    const cleanName = data.cashierName.trim();
    const pin = data.pin;

    // Check 1: Individual Cashier PIN via SECURITY DEFINER RPC
    const { data: staffUnlock, error: staffError } = await supabase
      .rpc("cashier_unlock_by_staff_pin", {
        _slug: cleanSlug,
        _pin: pin,
        _cashier_name: cleanName,
        _device_name: data.deviceName || cleanName,
      })
      .maybeSingle();

    if (staffError) {
      return {
        ok: false as const,
        error: staffError.message || "Invalid cashier PIN",
      };
    }

    if (staffUnlock) {
      const res = staffUnlock as Record<string, unknown>;
      return {
        ok: true as const,
        mode: "staff" as const,
        business_id: res["business_id"] as string,
        business_slug: res["business_slug"] as string,
        name_ar: res["name_ar"] as string,
        name_en: res["name_en"] as string,
        branch_name_ar: res["branch_name_ar"] as string | undefined,
        branch_name_en: res["branch_name_en"] as string | undefined,
        staff_name_ar: (res["staff_name_ar"] as string) || cleanName,
        staff_name_en: (res["staff_name_en"] as string) || cleanName,
        cashier_session: res["cashier_session"] as string,
        session_expires_at: res["session_expires_at"] as string,
        cashier_name: cleanName,
        error: null as string | null,
      };
    }

    // Check 2: Global Business PIN (cashier_unlock)
    const { data: globalUnlock, error: globalError } = await supabase
      .rpc("cashier_unlock", {
        _slug: cleanSlug,
        _pin: pin,
      })
      .maybeSingle();

    if (!globalError && globalUnlock) {
      const res = globalUnlock as Record<string, unknown>;
      return {
        ok: true as const,
        mode: "global" as const,
        business_id: res["business_id"] as string,
        business_slug: res["business_slug"] as string,
        name_ar: res["name_ar"] as string,
        name_en: res["name_en"] as string,
        branch_name_ar: undefined,
        branch_name_en: undefined,
        staff_name_ar: cleanName,
        staff_name_en: cleanName,
        cashier_session: res["cashier_session"] as string,
        session_expires_at: res["session_expires_at"] as string,
        cashier_name: cleanName,
        error: null as string | null,
      };
    }

    return {
      ok: false as const,
      error: "Incorrect business slug or cashier PIN",
      business_id: null,
      business_slug: null,
      name_ar: null,
      name_en: null,
      branch_name_ar: undefined,
      branch_name_en: undefined,
      staff_name_ar: null,
      staff_name_en: null,
      cashier_session: null,
      session_expires_at: null,
      cashier_name: null,
    };
  });

const pushSchema = z.object({
  accessToken: z.string().min(20),
  businessId: z.string().uuid(),
  slug: z.string().min(1).max(64),
  titleAr: z.string().max(80),
  titleEn: z.string().max(80),
  bodyAr: z.string().max(300),
  bodyEn: z.string().max(300),
  segment: z.enum(["all", "inactive_14", "inactive_30", "inactive_60"]).default("all"),
});

export const sendWalletPush = createServerFn({ method: "POST" })
  .validator((d: unknown) => pushSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient(data.accessToken);
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(data.accessToken);

    if (userError || !user) {
      throw new Error("Your merchant session expired. Sign in again.");
    }

    const { data: business, error: businessError } = await supabase
      .from("businesses")
      .select(
        "id,owner_id,plan,name_ar,name_en,offer_en,target_stamps,brand_color,accent_color,logo_url,offer_ar,custom_domain,template_id",
      )
      .eq("id", data.businessId)
      .eq("slug", data.slug)
      .eq("owner_id", user.id)
      .maybeSingle();

    if (businessError || !business || business.owner_id !== user.id) {
      throw new Error("You cannot send campaigns for this business");
    }

    if (!isProPlan((business as { plan?: string | null }).plan)) {
      throw new Error("Pro plan is required to send push campaigns.");
    }

    const rawTemplateId: string | null =
      business.template_id ??
      (business.custom_domain?.startsWith("tpl_") ? business.custom_domain : null);

    const branding = resolveRestaurantBranding({
      brandColor: business.brand_color,
      accentColor: business.accent_color,
      templateId: rawTemplateId,
      offerEn: business.offer_en,
      offerAr: business.offer_ar,
      nameEn: business.name_en,
      nameAr: business.name_ar,
    });

    let passesQuery = supabase
      .from("pass_instances")
      .select("serial,wallet_serial,program_type,stamps,points,morphed,last_visit_at")
      .eq("business_id", business.id)
      .not("wallet_serial", "is", null)
      .limit(100); // ponytail: one batch is enough for MVP; add a queue when campaigns exceed 100 passes.

    if (data.segment !== "all") {
      const days = Number(data.segment.split("_")[1]);
      const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
      passesQuery = passesQuery.or(`last_visit_at.is.null,last_visit_at.lt.${cutoff}`);
    }

    const { data: passes, error: passesError } = await passesQuery;
    if (passesError) throw new Error(passesError.message);
    if (!passes?.length)
      return { ok: false as const, error: "No wallet passes match this segment" };

    const notification = [data.titleEn.trim(), data.bodyEn.trim()].filter(Boolean).join(" — ");
    const targetStamps = business.target_stamps ?? 9;
    const icon = branding.stampIcon;

    const results = await Promise.all(
      passes.map(async (pass) => {
        const isStampCard = pass.program_type === "stamp" || pass.program_type === "coupon_morph";
        let stripDataUri: string | undefined;
        let stripUrl: string | undefined;
        if (isStampCard && branding.tierMode === "pro") {
          try {
            stripUrl = getPublicStripUrl(
              data.slug,
              pass.stamps,
              targetStamps,
              branding.brandHex,
              branding.accentHex,
              icon,
              branding.stripStyle,
              null,
              branding.finalStampIcon,
            );
            if (!stripUrl) {
              stripDataUri = generateStampStripDataUri({
                targetStamps,
                stamps: pass.stamps,
                brandColor: branding.brandHex,
                accentColor: branding.accentHex,
                stampIcon: icon,
                finalStampIcon: branding.finalStampIcon,
                stripStyle: branding.stripStyle,
              });
            }
          } catch {
            // Graceful fallback to text payload
          }
        }

        const passState: WalletPassState = {
          serial: pass.serial,
          businessName: business.name_en,
          offer: business.offer_en ?? "",
          programType: pass.program_type,
          stamps: pass.stamps,
          points: pass.points,
          morphed: pass.morphed,
          targetStamps,
          notification,
          brandColor: branding.brandHex,
          accentColor: branding.accentHex,
          stripUrl,
          stripDataUri,
          logoUrl: business.logo_url,
          stampIcon: icon,
          finalStampIcon: branding.finalStampIcon,
          colorPreset: branding.colorPreset,
          stripStyle: branding.stripStyle,
          tierMode: branding.tierMode,
        };

        const res = await walletFetch(
          "PUT",
          `/passes/${encodeURIComponent(pass.wallet_serial!)}`,
          buildWalletPassPayload(passState),
        );

        if (
          !res.ok &&
          (res.status === 400 ||
            res.status === 403 ||
            res.error?.toLowerCase().includes("pro") ||
            res.error?.toLowerCase().includes("plan"))
        ) {
          return walletFetch(
            "PUT",
            `/passes/${encodeURIComponent(pass.wallet_serial!)}`,
            buildBaselineWalletPassPayload(passState),
          );
        }

        return res;
      }),
    );
    const failed = results.filter((result) => !result.ok).length;
    return {
      ok: failed === 0,
      error: failed ? `${failed} wallet update${failed === 1 ? "" : "s"} failed` : null,
    };
  });

const saveOnboardingProgressSchema = z.object({
  accessToken: z.string().min(20),
  businessId: z.string().uuid().optional(),
  step: z.enum(["business", "plan", "loyalty", "reward", "location", "launch", "completed"]),
  completed: z.boolean().optional(),
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    .optional(),
  nameEn: z.string().trim().min(1).max(120).optional(),
  nameAr: z.string().trim().min(1).max(120).optional(),
  programType: z.enum(["stamp", "points", "coupon_morph"]).optional(),
  brandColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  accentColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .optional(),
  templateId: z.string().max(250).optional(),
  baseTemplateId: z.string().max(80).optional(),
  stampIcon: z.string().max(32).optional(),
  finalStampIcon: z
    .enum(["sparkles", "crown", "trophy", "party", "check", "gift"])
    .nullable()
    .optional(),
  logoUrl: z.string().max(500).nullable().optional(),
  cashierPin: z
    .string()
    .regex(/^\d{4}$/)
    .optional(),
  stripStyle: z.enum(["pizzatown", "nails_white", "linear_dark"]).optional(),
  colorPreset: z.enum(["dark", "blue", "green", "red", "purple", "orange"]).optional(),
  tierMode: z.enum(["free", "pro"]).optional(),
  targetStamps: z.number().int().positive().max(30).optional(),
  offerEn: z.string().max(250).optional(),
  offerAr: z.string().max(250).optional(),
  sarPerPoint: z.number().int().positive().optional(),
  pointsPerReward: z.number().int().positive().optional(),
  requestedPlan: z.string().max(64).optional(),
  mainBranchNameAr: z.string().max(120).optional(),
  mainBranchNameEn: z.string().max(120).optional(),
  mainBranchAddressAr: z.string().max(250).optional(),
  mainBranchAddressEn: z.string().max(250).optional(),
});

export const saveOnboardingProgressServerFn = createServerFn({ method: "POST" })
  .validator((d: unknown) => saveOnboardingProgressSchema.parse(d))
  .handler(async ({ data }) => {
    const userSupabase = createUserSupabaseClient(data.accessToken);
    const {
      data: { user },
      error: authError,
    } = await userSupabase.auth.getUser(data.accessToken);

    if (authError || !user) {
      throw new Error("Authentication required");
    }

    const adminSupabase = hasServiceRoleKey() ? createAdminSupabaseClient() : null;
    const dbClient = adminSupabase ?? userSupabase;
    const nowIso = new Date().toISOString();

    let targetBusinessId = data.businessId;
    let allowCrossOwnerUpdate = false;

    if (targetBusinessId) {
      const { data: existing, error: lookupError } = await dbClient
        .from("businesses")
        .select("id,owner_id,merchant_email")
        .eq("id", targetBusinessId)
        .maybeSingle();

      if (lookupError || !existing) {
        throw new Error("Business not found");
      }

      const ownerMatches = existing.owner_id === user.id;
      const emailMatches = Boolean(
        existing.merchant_email &&
        user.email &&
        existing.merchant_email.toLowerCase() === user.email.toLowerCase(),
      );

      let hasRoleAccess = false;
      if (!ownerMatches && !emailMatches) {
        const { data: roles } = await dbClient
          .from("user_roles")
          .select("role,business_id")
          .eq("user_id", user.id)
          .in("role", ["super_admin", "merchant"]);

        for (const r of roles ?? []) {
          if (r.role === "super_admin") {
            allowCrossOwnerUpdate = true;
            hasRoleAccess = true;
            break;
          }
          if (r.role === "merchant" && r.business_id === targetBusinessId) {
            allowCrossOwnerUpdate = true;
            hasRoleAccess = true;
          }
        }
      }

      if (!ownerMatches && !emailMatches && !hasRoleAccess) {
        throw new Error("Forbidden: you do not have permission to update this business");
      }

      if (emailMatches && !existing.owner_id && adminSupabase) {
        await adminSupabase
          .from("businesses")
          .update({ owner_id: user.id })
          .eq("id", targetBusinessId);
      }
    } else {
      if (!data.slug || (!data.nameEn && !data.nameAr)) {
        throw new Error("Business ID or initial store identity is required");
      }

      const cleanSlug = data.slug.toLowerCase().trim();
      const cleanNameEn = (data.nameEn ?? data.nameAr ?? "").trim();
      const cleanNameAr = (data.nameAr ?? data.nameEn ?? "").trim();

      if (adminSupabase) {
        const { data: created, error: insertError } = await adminSupabase
          .from("businesses")
          .insert({
            owner_id: user.id,
            slug: cleanSlug,
            name_en: cleanNameEn,
            name_ar: cleanNameAr,
            plan: "single_location",
            status: "active",
          })
          .select("id")
          .single();

        if (insertError || !created) {
          throw new Error(insertError?.message ?? "Could not create business");
        }

        targetBusinessId = created.id as string;

        await adminSupabase
          .from("user_roles")
          .upsert(
            { user_id: user.id, role: "merchant", business_id: targetBusinessId },
            { onConflict: "user_id,role,business_id", ignoreDuplicates: true },
          );

        await adminSupabase.from("business_subscriptions").upsert(
          {
            business_id: targetBusinessId,
            plan_code: "single_location",
            requested_plan_code: "single_location",
            status: "pending",
            updated_at: nowIso,
          },
          { onConflict: "business_id" },
        );
      } else {
        const { data: rpcData, error: rpcError } = await userSupabase.rpc(
          "bootstrap_owner_business",
          {
            _slug: cleanSlug,
            _name_ar: cleanNameAr,
            _name_en: cleanNameEn,
            _plan: "single_location",
          },
        );
        if (rpcError) {
          throw new Error(rpcError.message);
        }
        const row = (Array.isArray(rpcData) ? rpcData[0] : rpcData) as {
          business_id?: string;
        } | null;
        if (!row?.business_id) {
          throw new Error("Could not create business");
        }
        targetBusinessId = row.business_id;
      }
    }

    // Enforce punch-card ("stamp") mode and Free-tier limits for non-Pro plans
    let businessPlan: string | null = null;
    if (targetBusinessId) {
      const { data: bizPlanRow } = await dbClient
        .from("businesses")
        .select("plan")
        .eq("id", targetBusinessId)
        .maybeSingle();
      businessPlan = (bizPlanRow as { plan?: string | null } | null)?.plan ?? null;
    }

    const isPro = isProPlan(businessPlan);
    const effectiveTierMode = isPro && data.tierMode === "pro" ? "pro" : "free";
    const syncedPreset =
      data.colorPreset ?? (data.brandColor ? nearestFreeColorPreset(data.brandColor) : undefined);

    const effectiveBrandColor =
      effectiveTierMode === "free" && syncedPreset
        ? FREE_TIER_PRESETS[syncedPreset]
        : effectiveTierMode === "free" && data.brandColor
          ? FREE_TIER_PRESETS[nearestFreeColorPreset(data.brandColor)]
          : data.brandColor;

    const effectiveAccentColor =
      effectiveTierMode === "free" && syncedPreset
        ? WALLET_COLOR_PRESETS[syncedPreset].accent
        : effectiveTierMode === "free" && data.accentColor
          ? WALLET_COLOR_PRESETS[nearestFreeColorPreset(effectiveBrandColor)].accent
          : data.accentColor;

    const resolvedTemplateId =
      data.stampIcon ||
      data.finalStampIcon !== undefined ||
      data.stripStyle ||
      data.colorPreset ||
      data.tierMode
        ? serializePassTemplateMeta({
            baseId: data.baseTemplateId ?? "blank",
            stampIcon: data.stampIcon,
            finalStampIcon: data.finalStampIcon,
            stripStyle: effectiveTierMode === "pro" ? data.stripStyle : "pizzatown",
            colorPreset: syncedPreset,
            tierMode: effectiveTierMode,
            brandColor: effectiveBrandColor,
          })
        : data.templateId;

    const businessUpdates: Record<string, unknown> = {};
    if (data.nameEn !== undefined) businessUpdates["name_en"] = data.nameEn.trim();
    if (data.nameAr !== undefined) businessUpdates["name_ar"] = data.nameAr.trim();
    if (data.logoUrl !== undefined) businessUpdates["logo_url"] = data.logoUrl;
    if (data.cashierPin !== undefined) businessUpdates["cashier_pin"] = data.cashierPin;
    if (data.programType !== undefined) businessUpdates["program_type"] = "stamp";
    if (effectiveBrandColor !== undefined) businessUpdates["brand_color"] = effectiveBrandColor;
    if (effectiveAccentColor !== undefined) businessUpdates["accent_color"] = effectiveAccentColor;
    if (resolvedTemplateId !== undefined) businessUpdates["template_id"] = resolvedTemplateId;
    if (data.targetStamps !== undefined) businessUpdates["target_stamps"] = data.targetStamps;
    if (data.offerEn !== undefined) businessUpdates["offer_en"] = data.offerEn;
    if (data.offerAr !== undefined) businessUpdates["offer_ar"] = data.offerAr;
    if (data.sarPerPoint !== undefined) businessUpdates["sar_per_point"] = data.sarPerPoint;
    if (data.pointsPerReward !== undefined) {
      businessUpdates["points_per_reward"] = data.pointsPerReward;
    }

    if (Object.keys(businessUpdates).length > 0) {
      let updateQuery = dbClient
        .from("businesses")
        .update(businessUpdates)
        .eq("id", targetBusinessId);
      if (!allowCrossOwnerUpdate) {
        updateQuery = updateQuery.eq("owner_id", user.id);
      }
      const { error: updateError } = await updateQuery;
      if (updateError) {
        throw new Error(updateError.message);
      }
    }

    let canonicalRequestedPlan: string | undefined;
    if (data.requestedPlan) {
      const lowerPlan = data.requestedPlan.trim().toLowerCase();
      canonicalRequestedPlan =
        lowerPlan === "multi_location" || lowerPlan === "growth" || lowerPlan === "enterprise"
          ? "multi_location"
          : "single_location";

      if (adminSupabase) {
        try {
          const { error: subErr } = await adminSupabase.from("business_subscriptions").upsert(
            {
              business_id: targetBusinessId,
              plan_code: "single_location",
              requested_plan_code: canonicalRequestedPlan,
              updated_at: nowIso,
            },
            { onConflict: "business_id" },
          );
          if (subErr) {
            console.warn("Non-blocking business_subscriptions sync warning:", subErr.message);
          }
        } catch (subErr) {
          console.warn("Non-blocking business_subscriptions sync error:", subErr);
        }
      }
    }

    if (
      data.mainBranchNameAr ||
      data.mainBranchNameEn ||
      data.mainBranchAddressAr ||
      data.mainBranchAddressEn
    ) {
      try {
        const branchUpdates: Record<string, unknown> = { updated_at: nowIso };
        if (data.mainBranchNameAr?.trim()) branchUpdates["name_ar"] = data.mainBranchNameAr.trim();
        if (data.mainBranchNameEn?.trim()) branchUpdates["name_en"] = data.mainBranchNameEn.trim();
        if (data.mainBranchAddressAr?.trim()) {
          branchUpdates["address_ar"] = data.mainBranchAddressAr.trim();
        }
        if (data.mainBranchAddressEn?.trim()) {
          branchUpdates["address_en"] = data.mainBranchAddressEn.trim();
        }
        const { error: branchErr } = await dbClient
          .from("branches")
          .update(branchUpdates)
          .eq("business_id", targetBusinessId)
          .eq("code", "main");
        if (branchErr) {
          console.warn("Non-blocking main branch update warning:", branchErr.message);
        }
      } catch (branchErr) {
        console.warn("Non-blocking main branch update error:", branchErr);
      }
    }

    const isCompleted = Boolean(data.completed) || data.step === "completed";
    const targetStep = isCompleted ? "completed" : data.step;

    // Non-blocking progress sync on public.business_onboarding:
    // Use admin upsert only when a real service_role key exists; otherwise call SECURITY DEFINER RPCs
    // via userSupabase and never throw so onboarding step transitions are never blocked.
    try {
      if (adminSupabase) {
        const { error: onboardingError } = await adminSupabase.from("business_onboarding").upsert(
          {
            business_id: targetBusinessId,
            step: targetStep,
            completed: isCompleted,
            ...(isCompleted ? { completed_at: nowIso } : {}),
            updated_at: nowIso,
          },
          { onConflict: "business_id" },
        );
        if (onboardingError) {
          console.warn("Non-blocking business_onboarding upsert warning:", onboardingError.message);
        }
      } else if (isCompleted) {
        const { error: rpcError } = await userSupabase.rpc("complete_onboarding", {
          _business_id: targetBusinessId,
        });
        if (rpcError) {
          console.warn("Non-blocking complete_onboarding RPC warning:", rpcError.message);
          const { error: updateErr } = await userSupabase
            .from("business_onboarding")
            .update({
              step: "completed",
              completed: true,
              completed_at: nowIso,
              updated_at: nowIso,
            })
            .eq("business_id", targetBusinessId);
          if (updateErr) {
            console.warn("Non-blocking business_onboarding update warning:", updateErr.message);
          }
        }
      } else {
        const { error: rpcError } = await userSupabase.rpc("save_onboarding_step", {
          _business_id: targetBusinessId,
          _step: targetStep,
          _requested_plan: canonicalRequestedPlan ?? null,
        });
        if (rpcError) {
          console.warn("Non-blocking save_onboarding_step RPC warning:", rpcError.message);
          const { error: updateErr } = await userSupabase
            .from("business_onboarding")
            .update({
              step: targetStep,
              completed: false,
              updated_at: nowIso,
            })
            .eq("business_id", targetBusinessId);
          if (updateErr) {
            console.warn("Non-blocking business_onboarding update warning:", updateErr.message);
          }
        }
      }
    } catch (onboardingSyncErr) {
      console.warn("Non-blocking business_onboarding sync error:", onboardingSyncErr);
    }

    return {
      ok: true as const,
      businessId: targetBusinessId,
      step: targetStep,
      completed: isCompleted,
      templateId: resolvedTemplateId ?? null,
    };
  });

// ============================================================================
// Versioned Pass Lifecycle, Silent Cosmetic Sync, Undo, Pass Options & Recovery
// ============================================================================

async function pushSilentPassUpdatesForBusiness(params: {
  db: ReturnType<typeof createServerSupabaseClient>;
  business: {
    id: string;
    slug: string;
    name_ar: string | null;
    name_en: string | null;
    logo_url: string | null;
    brand_color: string | null;
    accent_color: string | null;
    offer_ar: string | null;
    offer_en: string | null;
    target_stamps: number | null;
    template_id?: string | null;
    custom_domain?: string | null;
    design_version?: number | null;
  };
  passIds?: string[];
  onlyFailed?: boolean;
}) {
  const { db, business, passIds, onlyFailed } = params;
  const rawTemplateId =
    business.template_id ??
    (business.custom_domain?.startsWith("tpl_") ? business.custom_domain : null);
  const branding = resolveRestaurantBranding({
    brandColor: business.brand_color,
    accentColor: business.accent_color,
    templateId: rawTemplateId,
    offerEn: business.offer_en,
    offerAr: business.offer_ar,
    nameEn: business.name_en,
    nameAr: business.name_ar,
  });

  let query = db
    .from("pass_instances")
    .select(
      "id,serial,wallet_serial,program_type,stamps,points,morphed,offer_version_id,preferred_lang,allow_geo_alerts",
    )
    .eq("business_id", business.id)
    .not("wallet_serial", "is", null)
    .limit(100);

  if (passIds && passIds.length > 0) {
    query = query.in("id", passIds);
  }
  if (onlyFailed) {
    query = query.eq("wallet_sync_status", "failed");
  }

  const { data: passes } = await query;
  if (!passes || passes.length === 0) {
    return { synced: 0, failed: 0 };
  }

  const { data: offers } = await db
    .from("offer_versions")
    .select("id,target_stamps,reward_title_en,reward_title_ar")
    .eq("business_id", business.id);
  const offerMap = new Map(
    (offers ?? []).map((o) => [
      o.id as string,
      o as {
        id: string;
        target_stamps: number;
        reward_title_en: string;
        reward_title_ar: string | null;
      },
    ]),
  );

  const designVersion = business.design_version ?? 1;
  const results = await Promise.all(
    passes.map(async (pass) => {
      const offer = pass.offer_version_id ? offerMap.get(pass.offer_version_id as string) : null;
      const targetStamps = offer?.target_stamps ?? business.target_stamps ?? 8;
      const offerEn = offer?.reward_title_en || business.offer_en || "Special Reward";
      const offerAr = offer?.reward_title_ar || business.offer_ar || null;
      const preferredLang: "en" | "ar" = pass.preferred_lang === "ar" ? "ar" : "en";
      const isStampCard = pass.program_type === "stamp" || pass.program_type === "coupon_morph";

      let stripUrl: string | undefined;
      let stripDataUri: string | undefined;
      if (isStampCard && branding.tierMode === "pro") {
        stripUrl = getPublicStripUrl(
          business.slug,
          pass.stamps,
          targetStamps,
          branding.brandHex,
          branding.accentHex,
          branding.stampIcon,
          branding.stripStyle,
          designVersion,
          branding.finalStampIcon,
        );
        if (!stripUrl) {
          try {
            stripDataUri = generateStampStripDataUri({
              targetStamps,
              stamps: pass.stamps,
              brandColor: branding.brandHex,
              accentColor: branding.accentHex,
              stampIcon: branding.stampIcon,
              finalStampIcon: branding.finalStampIcon,
              stripStyle: branding.stripStyle,
            });
          } catch {
            // fallback
          }
        }
      }

      const passState: WalletPassState = {
        serial: pass.serial,
        businessName:
          preferredLang === "ar"
            ? business.name_ar || business.name_en || "Loyalty Pass"
            : business.name_en || business.name_ar || "Loyalty Pass",
        offer: offerEn,
        offerAr,
        preferredLang,
        silent: true,
        allowGeoAlerts: pass.allow_geo_alerts !== false,
        programType: pass.program_type,
        stamps: pass.stamps,
        points: pass.points,
        morphed: pass.morphed,
        targetStamps,
        brandColor: branding.brandHex,
        accentColor: branding.accentHex,
        stripUrl,
        stripDataUri,
        logoUrl: business.logo_url,
        stampIcon: branding.stampIcon,
        finalStampIcon: branding.finalStampIcon,
        colorPreset: branding.colorPreset,
        stripStyle: branding.stripStyle,
        tierMode: branding.tierMode,
      };

      let res = await walletFetch(
        "PUT",
        `/passes/${encodeURIComponent(pass.wallet_serial!)}`,
        buildWalletPassPayload(passState),
      );
      if (
        !res.ok &&
        (res.status === 400 ||
          res.status === 403 ||
          res.error?.toLowerCase().includes("pro") ||
          res.error?.toLowerCase().includes("plan"))
      ) {
        res = await walletFetch(
          "PUT",
          `/passes/${encodeURIComponent(pass.wallet_serial!)}`,
          buildBaselineWalletPassPayload(passState),
        );
      }
      await recordWalletSyncOutcome(db, pass.serial, res);
      return res;
    }),
  );

  const synced = results.filter((r) => r.ok).length;
  return { synced, failed: results.length - synced };
}

const syncCosmeticSchema = z
  .object({
    accessToken: z.string().min(20),
    businessId: z.string().uuid(),
    nameEn: z.string().trim().max(120).optional().default(""),
    nameAr: z.string().trim().max(120).optional().default(""),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    logoUrl: z.string().max(500).nullable().optional(),
    templateId: z.string().max(250).nullable().optional(),
  })
  .refine((d) => Boolean(d.nameEn.trim() || d.nameAr.trim()), {
    message: "At least one business name (English or Arabic) is required",
  });

export const syncCosmeticDesignUpdate = createServerFn({ method: "POST" })
  .validator((d: unknown) => syncCosmeticSchema.parse(d))
  .handler(async ({ data }) => {
    const userSupabase = createUserSupabaseClient(data.accessToken);
    const {
      data: { user },
      error: userError,
    } = await userSupabase.auth.getUser(data.accessToken);
    if (userError || !user) {
      throw new Error("Your merchant session expired. Sign in again.");
    }

    const admin = createAdminSupabaseClient();
    const db = admin ?? userSupabase;

    const { data: biz, error: bizErr } = await userSupabase
      .from("businesses")
      .select(
        "id,slug,owner_id,name_ar,name_en,logo_url,brand_color,accent_color,offer_ar,offer_en,target_stamps,template_id,custom_domain,design_version",
      )
      .eq("id", data.businessId)
      .maybeSingle();

    if (bizErr || !biz) {
      throw new Error("Business not found or access denied");
    }

    const finalNameEn = data.nameEn.trim() || data.nameAr.trim() || biz.name_en;
    const finalNameAr = data.nameAr.trim() || data.nameEn.trim() || biz.name_ar;
    const nextDesignVersion = (Number(biz.design_version) || 1) + 1;
    const { error: updateErr } = await db
      .from("businesses")
      .update({
        name_en: finalNameEn,
        name_ar: finalNameAr,
        brand_color: data.brandColor,
        accent_color: data.accentColor,
        logo_url: data.logoUrl ?? null,
        template_id: data.templateId ?? biz.template_id ?? null,
        design_version: nextDesignVersion,
      })
      .eq("id", biz.id);

    if (updateErr) {
      throw new Error(updateErr.message);
    }

    const syncResult = await pushSilentPassUpdatesForBusiness({
      db,
      business: {
        ...biz,
        name_en: finalNameEn,
        name_ar: finalNameAr,
        brand_color: data.brandColor,
        accent_color: data.accentColor,
        logo_url: data.logoUrl ?? null,
        template_id: data.templateId ?? biz.template_id ?? null,
        design_version: nextDesignVersion,
      },
    });

    return {
      ok: true as const,
      designVersion: nextDesignVersion,
      syncedPasses: syncResult.synced,
      failedPasses: syncResult.failed,
    };
  });

const publishOfferSchema = z
  .object({
    accessToken: z.string().min(20),
    businessId: z.string().uuid(),
    targetStamps: z.number().int().min(1).max(30),
    rewardTitleEn: z.string().trim().max(200).nullable().optional(),
    rewardTitleAr: z.string().trim().max(200).nullable().optional(),
    // Optional cosmetic fields saved alongside rule publish
    nameEn: z.string().trim().max(120).optional(),
    nameAr: z.string().trim().max(120).optional(),
    brandColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    accentColor: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    logoUrl: z.string().max(500).nullable().optional(),
    templateId: z.string().max(250).nullable().optional(),
  })
  .refine((d) => Boolean(d.rewardTitleEn?.trim() || d.rewardTitleAr?.trim()), {
    message: "At least one reward title (English or Arabic) is required",
  });

export const publishOfferVersionUpdate = createServerFn({ method: "POST" })
  .validator((d: unknown) => publishOfferSchema.parse(d))
  .handler(async ({ data }) => {
    const userSupabase = createUserSupabaseClient(data.accessToken);
    const {
      data: { user },
      error: userError,
    } = await userSupabase.auth.getUser(data.accessToken);
    if (userError || !user) {
      throw new Error("Your merchant session expired. Sign in again.");
    }

    const { data: pubData, error: pubErr } = await userSupabase.rpc("publish_offer_version", {
      _business_id: data.businessId,
      _target_stamps: data.targetStamps,
      _reward_title_en: data.rewardTitleEn?.trim() || null,
      _reward_title_ar: data.rewardTitleAr?.trim() || null,
    });

    if (pubErr || !pubData) {
      throw new Error(pubErr?.message || "Failed to publish new offer version");
    }

    const res = pubData as {
      offer_version_id: string;
      version: number;
      migrated_count: number;
      legacy_protected_count: number;
      migrated_pass_ids?: string[];
    };

    const admin = createAdminSupabaseClient();
    const db = admin ?? userSupabase;

    // Also save any cosmetic edits that were changed in the same save
    if (
      data.brandColor ||
      data.accentColor ||
      data.nameEn ||
      data.nameAr ||
      data.templateId !== undefined
    ) {
      const { data: bizRow } = await db
        .from("businesses")
        .select("design_version")
        .eq("id", data.businessId)
        .maybeSingle();
      const nextDesignVersion = (Number(bizRow?.design_version) || 1) + 1;
      const cosmeticPatch: Record<string, unknown> = { design_version: nextDesignVersion };
      const cleanNameEn = data.nameEn?.trim() || data.nameAr?.trim();
      const cleanNameAr = data.nameAr?.trim() || data.nameEn?.trim();
      if (cleanNameEn) cosmeticPatch["name_en"] = cleanNameEn;
      if (cleanNameAr) cosmeticPatch["name_ar"] = cleanNameAr;
      if (data.brandColor) cosmeticPatch["brand_color"] = data.brandColor;
      if (data.accentColor) cosmeticPatch["accent_color"] = data.accentColor;
      if (data.logoUrl !== undefined) cosmeticPatch["logo_url"] = data.logoUrl;
      if (data.templateId !== undefined) cosmeticPatch["template_id"] = data.templateId;
      await db.from("businesses").update(cosmeticPatch).eq("id", data.businessId);
    }

    const { data: biz } = await db
      .from("businesses")
      .select(
        "id,slug,name_ar,name_en,logo_url,brand_color,accent_color,offer_ar,offer_en,target_stamps,template_id,custom_domain,design_version",
      )
      .eq("id", data.businessId)
      .maybeSingle();

    let syncedPasses = 0;
    if (biz && res.migrated_pass_ids && res.migrated_pass_ids.length > 0) {
      const syncResult = await pushSilentPassUpdatesForBusiness({
        db,
        business: biz,
        passIds: res.migrated_pass_ids,
      });
      syncedPasses = syncResult.synced;
    }

    return {
      ok: true as const,
      offerVersionId: res.offer_version_id,
      version: res.version,
      migratedCount: res.migrated_count,
      legacyProtectedCount: res.legacy_protected_count,
      syncedPasses,
    };
  });

const undoActionSchema = z.object({
  slug: z.string().min(1).max(64),
  cashierSession: cashierSessionSchema,
  ledgerId: z.string().uuid(),
});

export const undoCashierAction = createServerFn({ method: "POST" })
  .validator((d: unknown) => undoActionSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const admin = createAdminSupabaseClient();
    const db = admin ?? supabase;

    const { data: undoData, error: undoErr } = await supabase.rpc("cashier_undo_action", {
      _slug: data.slug,
      _session_token: data.cashierSession,
      _ledger_id: data.ledgerId,
    });

    if (undoErr || !undoData) {
      const sessionExpired = /Cashier session invalid or expired/i.test(undoErr?.message || "");
      return {
        ok: false as const,
        sessionExpired,
        error: undoErr?.message || "Failed to undo action",
      };
    }

    const res = undoData as {
      pass_serial: string;
      wallet_serial: string | null;
      stamps: number;
      target_stamps: number;
      offer_version: number;
      offer_title_en: string;
      offer_title_ar: string | null;
      unlocked_rewards_count: number;
      preferred_lang: "en" | "ar";
      allow_geo_alerts: boolean;
    };

    let walletSynced = false;
    if (res.wallet_serial) {
      const biz = await fetchBusinessRowBySlug(db, supabase, data.slug);
      if (biz) {
        const rawTemplateId =
          biz.template_id ?? (biz.custom_domain?.startsWith("tpl_") ? biz.custom_domain : null);
        const branding = resolveRestaurantBranding({
          brandColor: biz.brand_color,
          accentColor: biz.accent_color,
          templateId: rawTemplateId,
          offerEn: res.offer_title_en,
          offerAr: res.offer_title_ar,
          nameEn: biz.name_en,
          nameAr: biz.name_ar,
        });
        const stripUrl =
          branding.tierMode === "pro"
            ? getPublicStripUrl(
                data.slug,
                res.stamps,
                res.target_stamps,
                branding.brandHex,
                branding.accentHex,
                branding.stampIcon,
                branding.stripStyle,
                biz.design_version ?? 1,
                branding.finalStampIcon,
              )
            : undefined;
        const passState: WalletPassState = {
          serial: res.pass_serial,
          businessName:
            res.preferred_lang === "ar"
              ? biz.name_ar || biz.name_en || "Loyalty Pass"
              : biz.name_en || biz.name_ar || "Loyalty Pass",
          offer: res.offer_title_en || res.offer_title_ar || "",
          offerAr: res.offer_title_ar,
          preferredLang: res.preferred_lang,
          silent: true,
          unlockedRewardsCount: res.unlocked_rewards_count,
          allowGeoAlerts: res.allow_geo_alerts,
          programType: "stamp",
          stamps: res.stamps,
          points: 0,
          morphed: false,
          targetStamps: res.target_stamps,
          brandColor: branding.brandHex,
          accentColor: branding.accentHex,
          stripUrl,
          logoUrl: biz.logo_url,
          stampIcon: branding.stampIcon,
          finalStampIcon: branding.finalStampIcon,
          colorPreset: branding.colorPreset,
          stripStyle: branding.stripStyle,
          tierMode: branding.tierMode,
        };
        let wf = await walletFetch(
          "PUT",
          `/passes/${encodeURIComponent(res.wallet_serial)}`,
          buildWalletPassPayload(passState),
        );
        if (!wf.ok && (wf.status === 400 || wf.status === 403)) {
          wf = await walletFetch(
            "PUT",
            `/passes/${encodeURIComponent(res.wallet_serial)}`,
            buildBaselineWalletPassPayload(passState),
          );
        }
        await recordWalletSyncOutcome(db, res.pass_serial, wf);
        walletSynced = wf.ok;
      }
    }

    return {
      ok: true as const,
      sessionExpired: false as const,
      error: null,
      walletSynced,
      stamps: res.stamps,
      targetStamps: res.target_stamps,
      offerVersion: res.offer_version,
      offerTitleEn: res.offer_title_en,
      offerTitleAr: res.offer_title_ar,
      unlockedRewardsCount: res.unlocked_rewards_count,
    };
  });

const passOptionSchema = z.object({
  slug: z.string().min(1).max(64),
  cashierSession: cashierSessionSchema,
  serial: z.string().min(1).max(128),
  option: z.enum(["allow_geo_alerts", "switch_to_latest_offer"]),
  value: z.boolean().optional(),
});

export const updateCashierPassOption = createServerFn({ method: "POST" })
  .validator((d: unknown) => passOptionSchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const admin = createAdminSupabaseClient();
    const db = admin ?? supabase;

    const { data: optData, error: optErr } = await supabase.rpc("cashier_update_pass_option", {
      _slug: data.slug,
      _session_token: data.cashierSession,
      _serial: data.serial,
      _option: data.option,
      _value: data.value ?? null,
    });

    if (optErr || !optData) {
      const sessionExpired = /Cashier session invalid or expired/i.test(optErr?.message || "");
      return {
        ok: false as const,
        sessionExpired,
        error: optErr?.message || "Failed to update pass option",
      };
    }

    const res = optData as {
      pass_serial: string;
      wallet_serial: string | null;
      allow_geo_alerts: boolean;
      stamps: number;
      target_stamps: number;
      offer_version: number;
      offer_title_en: string;
      offer_title_ar: string | null;
      preferred_lang: "en" | "ar";
    };

    if (res.wallet_serial) {
      const biz = await fetchBusinessRowBySlug(db, supabase, data.slug);
      if (biz) {
        const rawTemplateId =
          biz.template_id ?? (biz.custom_domain?.startsWith("tpl_") ? biz.custom_domain : null);
        const branding = resolveRestaurantBranding({
          brandColor: biz.brand_color,
          accentColor: biz.accent_color,
          templateId: rawTemplateId,
          offerEn: res.offer_title_en,
          offerAr: res.offer_title_ar,
          nameEn: biz.name_en,
          nameAr: biz.name_ar,
        });
        const stripUrl =
          branding.tierMode === "pro"
            ? getPublicStripUrl(
                data.slug,
                res.stamps,
                res.target_stamps,
                branding.brandHex,
                branding.accentHex,
                branding.stampIcon,
                branding.stripStyle,
                biz.design_version ?? 1,
                branding.finalStampIcon,
              )
            : undefined;
        const passState: WalletPassState = {
          serial: res.pass_serial,
          businessName:
            res.preferred_lang === "ar"
              ? biz.name_ar || biz.name_en || "Loyalty Pass"
              : biz.name_en || biz.name_ar || "Loyalty Pass",
          offer: res.offer_title_en,
          offerAr: res.offer_title_ar,
          preferredLang: res.preferred_lang,
          silent: true,
          allowGeoAlerts: res.allow_geo_alerts,
          programType: "stamp",
          stamps: res.stamps,
          points: 0,
          morphed: false,
          targetStamps: res.target_stamps,
          brandColor: branding.brandHex,
          accentColor: branding.accentHex,
          stripUrl,
          logoUrl: biz.logo_url,
          stampIcon: branding.stampIcon,
          finalStampIcon: branding.finalStampIcon,
          colorPreset: branding.colorPreset,
          stripStyle: branding.stripStyle,
          tierMode: branding.tierMode,
        };
        let wf = await walletFetch(
          "PUT",
          `/passes/${encodeURIComponent(res.wallet_serial)}`,
          buildWalletPassPayload(passState),
        );
        if (!wf.ok && (wf.status === 400 || wf.status === 403)) {
          wf = await walletFetch(
            "PUT",
            `/passes/${encodeURIComponent(res.wallet_serial)}`,
            buildBaselineWalletPassPayload(passState),
          );
        }
        await recordWalletSyncOutcome(db, res.pass_serial, wf);
      }
    }

    return {
      ok: true as const,
      sessionExpired: false as const,
      error: null,
      allowGeoAlerts: res.allow_geo_alerts,
      stamps: res.stamps,
      targetStamps: res.target_stamps,
      offerVersion: res.offer_version,
      offerTitleEn: res.offer_title_en,
      offerTitleAr: res.offer_title_ar,
    };
  });

const issueRecoverySchema = z.object({
  // Owner auth
  accessToken: z.string().min(20).optional(),
  businessId: z.string().uuid().optional(),
  // Cashier auth
  slug: z.string().min(1).max(64).optional(),
  cashierSession: cashierSessionSchema.optional(),
  // Target customer
  passInstanceId: z.string().uuid().optional(),
  query: z.string().trim().min(1).max(128).optional(),
});

export const issuePassRecoveryLink = createServerFn({ method: "POST" })
  .validator((d: unknown) => issueRecoverySchema.parse(d))
  .handler(async ({ data }) => {
    const client = data.accessToken
      ? createUserSupabaseClient(data.accessToken)
      : createServerSupabaseClient();

    const { data: recData, error: recErr } = await client.rpc("issue_pass_recovery_link", {
      _business_id: data.businessId ?? null,
      _pass_instance_id: data.passInstanceId ?? null,
      _slug: data.slug ?? null,
      _cashier_session: data.cashierSession ?? null,
      _query: data.query ?? null,
    });

    if (recErr || !recData) {
      return {
        ok: false as const,
        error: recErr?.message || "Could not issue pass recovery link",
      };
    }

    const res = recData as {
      token: string;
      expires_at: string;
      pass_instance_id: string;
      pass_serial: string;
      customer_phone: string | null;
      stamps: number;
      wallet_attached: boolean;
      business_slug: string;
      business_name_en: string;
      business_name_ar: string;
    };

    return {
      ok: true as const,
      error: null,
      token: res.token,
      recoveryPath: `/recover/${res.token}`,
      expiresAt: res.expires_at,
      passInstanceId: res.pass_instance_id,
      passSerial: res.pass_serial,
      customerPhone: res.customer_phone,
      stamps: res.stamps,
      walletAttached: res.wallet_attached,
      businessSlug: res.business_slug,
      businessNameEn: res.business_name_en,
      businessNameAr: res.business_name_ar,
    };
  });

const redeemRecoverySchema = z.object({
  token: z.string().min(32).max(128),
});

export const redeemPassRecoveryToken = createServerFn({ method: "GET" })
  .validator((d: unknown) => redeemRecoverySchema.parse(d))
  .handler(async ({ data }) => {
    const supabase = createServerSupabaseClient();
    const { data: recData, error } = await supabase.rpc("redeem_pass_recovery_token", {
      _token: data.token.trim(),
    });

    if (error || !recData) {
      return {
        ok: false as const,
        error: error?.message || "Recovery link is invalid or expired",
      };
    }

    const res = recData as {
      ok: boolean;
      error?: string;
      pass_serial?: string;
      wallet_serial?: string | null;
      stamps?: number;
      target_stamps?: number;
      offer_version?: number;
      offer_title_en?: string;
      offer_title_ar?: string | null;
      unlocked_rewards_count?: number;
      preferred_lang?: "en" | "ar";
      business_slug?: string;
      business_name_en?: string;
      business_name_ar?: string;
      brand_color?: string | null;
      accent_color?: string | null;
      logo_url?: string | null;
      expires_at?: string;
    };

    if (!res.ok || !res.pass_serial) {
      return {
        ok: false as const,
        error: res.error || "Recovery link is invalid or expired",
      };
    }

    const shareUrl = res.wallet_serial
      ? `https://walletwallet.dev/p/${encodeURIComponent(res.wallet_serial)}`
      : null;

    return {
      ok: true as const,
      error: null,
      passSerial: res.pass_serial,
      stamps: res.stamps ?? 0,
      targetStamps: res.target_stamps ?? 8,
      offerVersion: res.offer_version ?? 1,
      offerTitleEn: res.offer_title_en ?? "",
      offerTitleAr: res.offer_title_ar ?? null,
      unlockedRewardsCount: res.unlocked_rewards_count ?? 0,
      preferredLang: res.preferred_lang === "ar" ? ("ar" as const) : ("en" as const),
      businessSlug: res.business_slug ?? "",
      businessNameEn: res.business_name_en ?? "",
      businessNameAr: res.business_name_ar ?? "",
      brandColor: res.brand_color ?? "#059669",
      accentColor: res.accent_color ?? "#F59E0B",
      logoUrl: res.logo_url ?? null,
      appleUrl: shareUrl,
      googleUrl: shareUrl,
      expiresAt: res.expires_at ?? null,
    };
  });
