// @ts-expect-error Cloudflare supplies this runtime module to Pages Functions.
import { env } from "cloudflare:workers";
import {
  createAdminSupabaseClient,
  type createServerSupabaseClient,
} from "./server-supabase.ts";
import {
  buildBaselineWalletPassPayload,
  buildWalletPassPayload,
  type WalletPassState,
} from "./wallet-payload.ts";
import { resolveRestaurantBranding } from "./wallet-tier.ts";
import { generateStampStripDataUri } from "./strip-generator.ts";

export type WalletBusinessBrandingRow = {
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

const BUSINESS_BRANDING_COLUMNS =
  "id,slug,name_ar,name_en,logo_url,brand_color,accent_color,program_type,offer_ar,offer_en,target_stamps,sar_per_point,points_per_reward,custom_domain,template_id,status,design_version";

export async function walletFetchServer(
  method: "POST" | "PUT",
  path: string,
  body: unknown,
  overrideEnv?: Record<string, string | undefined>,
  retryCount = 0,
): Promise<{
  ok: boolean;
  status: number;
  error: string | null;
  data: unknown;
}> {
  const apiKey =
    overrideEnv?.["WALLETWALLET_API_KEY"] ??
    (env as Record<string, string | undefined> | undefined)?.["WALLETWALLET_API_KEY"] ??
    process.env["WALLETWALLET_API_KEY"];
  const apiUrl =
    overrideEnv?.["WALLETWALLET_API_URL"] ??
    (env as Record<string, string | undefined> | undefined)?.["WALLETWALLET_API_URL"] ??
    process.env["WALLETWALLET_API_URL"];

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
  }

  if (retryCount < 1 && (isNetworkError || (res && (res.status === 429 || res.status >= 500)))) {
    await new Promise((resolve) => setTimeout(resolve, 600));
    return walletFetchServer(method, path, body, overrideEnv, retryCount + 1);
  }

  if (isNetworkError || !res) {
    return { ok: false, status: 502, error: "WalletWallet request failed (network)", data: null };
  }

  if (!res.ok) {
    let errorDetail = `WalletWallet request failed (${res.status})`;
    try {
      const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === "string") errorDetail = parsed.error;
      else if (typeof parsed.message === "string") errorDetail = parsed.message;
    } catch {
      if (text && text.length < 200) errorDetail = text;
    }
    return { ok: false, status: res.status, error: errorDetail, data: null };
  }

  let data: unknown = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { ok: true, status: res.status, error: null, data };
}

export async function recordWalletSyncOutcome(
  db: ReturnType<typeof createServerSupabaseClient>,
  passSerial: string,
  result: { ok: boolean; error: string | null },
): Promise<void> {
  try {
    await db
      .from("pass_instances")
      .update({
        wallet_sync_status: result.ok ? "synced" : "failed",
        wallet_sync_error: result.ok
          ? null
          : (result.error ?? "WalletWallet sync failed").slice(0, 500),
        ...(result.ok ? { wallet_synced_at: new Date().toISOString() } : {}),
      })
      .eq("serial", passSerial);
  } catch {
    // Non-blocking: never break user-facing response if sync status update fails
  }
}

function buildPublicStripUrlFromOrigin(
  publicOrigin: string | undefined,
  slug: string,
  stamps: number,
  target: number,
  brandColor?: string | null,
  accentColor?: string | null,
  stampIcon?: string | null,
  stripStyle?: string | null,
  designVersion?: number | null,
): string | undefined {
  if (!publicOrigin || publicOrigin.includes("localhost") || publicOrigin.includes("127.0.0.1")) {
    return undefined;
  }
  const params = new URLSearchParams({
    stamps: String(stamps),
    target: String(target),
    v: designVersion ? String(designVersion) : String(Date.now()),
  });
  if (brandColor) params.set("brand", brandColor);
  if (accentColor) params.set("accent", accentColor);
  if (stampIcon) params.set("icon", stampIcon);
  if (stripStyle) params.set("style", stripStyle);
  return `${publicOrigin.replace(/\/$/, "")}/api/strip/${encodeURIComponent(slug)}.png?${params.toString()}`;
}

export async function pushSingleWalletPassUpdate(params: {
  db: ReturnType<typeof createServerSupabaseClient>;
  business: WalletBusinessBrandingRow;
  publicOrigin?: string;
  overrideEnv?: Record<string, string | undefined>;
  pass: {
    serial: string;
    walletSerial: string;
    programType: "stamp" | "points" | "coupon_morph";
    stamps: number;
    points?: number;
    morphed?: boolean;
    targetStamps: number;
    offerEn: string;
    offerAr?: string | null;
    preferredLang?: "en" | "ar";
    allowGeoAlerts?: boolean;
    unlockedRewardsCount?: number;
    notification?: string;
    silent?: boolean;
  };
}): Promise<{ synced: boolean; status: number; error: string | null }> {
  const { db, business, pass, publicOrigin, overrideEnv } = params;
  const rawTemplateId =
    business.template_id ??
    (business.custom_domain?.startsWith("tpl_") ? business.custom_domain : null);
  const branding = resolveRestaurantBranding({
    brandColor: business.brand_color ?? null,
    accentColor: business.accent_color ?? null,
    templateId: rawTemplateId,
    offerEn: pass.offerEn,
    offerAr: pass.offerAr ?? business.offer_ar ?? null,
    nameEn: business.name_en ?? null,
    nameAr: business.name_ar ?? null,
  });
  const preferredLang: "en" | "ar" = pass.preferredLang === "ar" ? "ar" : "en";
  const isStampCard = pass.programType === "stamp" || pass.programType === "coupon_morph";

  let stripUrl: string | undefined;
  let stripDataUri: string | undefined;
  if (isStampCard && branding.tierMode === "pro") {
    stripUrl = buildPublicStripUrlFromOrigin(
      publicOrigin,
      business.slug,
      pass.stamps,
      pass.targetStamps,
      branding.brandHex,
      branding.accentHex,
      branding.stampIcon,
      branding.stripStyle,
      business.design_version,
    );
    if (!stripUrl) {
      try {
        stripDataUri = generateStampStripDataUri({
          targetStamps: pass.targetStamps,
          stamps: pass.stamps,
          brandColor: branding.brandHex,
          accentColor: branding.accentHex,
          stampIcon: branding.stampIcon,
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
    offer: pass.offerEn,
    offerAr: pass.offerAr ?? null,
    preferredLang,
    unlockedRewardsCount: pass.unlockedRewardsCount ?? 0,
    allowGeoAlerts: pass.allowGeoAlerts !== false,
    programType: pass.programType,
    stamps: pass.stamps,
    points: pass.points ?? 0,
    morphed: pass.morphed ?? false,
    targetStamps: pass.targetStamps,
    brandColor: branding.brandHex,
    accentColor: branding.accentHex,
    logoUrl: business.logo_url ?? null,
    stampIcon: branding.stampIcon,
    finalStampIcon: branding.finalStampIcon,
    colorPreset: branding.colorPreset,
    stripStyle: branding.stripStyle,
    tierMode: branding.tierMode,
    ...(stripUrl !== undefined ? { stripUrl } : {}),
    ...(stripDataUri !== undefined ? { stripDataUri } : {}),
    ...(pass.silent !== undefined ? { silent: pass.silent } : {}),
    ...(pass.notification !== undefined ? { notification: pass.notification } : {}),
  };

  let res = await walletFetchServer(
    "PUT",
    `/passes/${encodeURIComponent(pass.walletSerial)}`,
    buildWalletPassPayload(passState),
    overrideEnv,
  );
  if (
    !res.ok &&
    (res.status === 400 ||
      res.status === 403 ||
      res.error?.toLowerCase().includes("pro") ||
      res.error?.toLowerCase().includes("plan"))
  ) {
    res = await walletFetchServer(
      "PUT",
      `/passes/${encodeURIComponent(pass.walletSerial)}`,
      buildBaselineWalletPassPayload(passState),
      overrideEnv,
    );
  }

  await recordWalletSyncOutcome(db, pass.serial, res);
  return { synced: res.ok, status: res.status, error: res.error };
}

export async function pushSilentPassUpdatesForBusinessServer(params: {
  db: ReturnType<typeof createServerSupabaseClient>;
  business: WalletBusinessBrandingRow;
  passIds?: string[];
  onlyFailed?: boolean;
  publicOrigin?: string;
  overrideEnv?: Record<string, string | undefined>;
}): Promise<{ synced: number; failed: number }> {
  const { db, business, passIds, onlyFailed, publicOrigin, overrideEnv } = params;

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

  const results = await Promise.all(
    passes.map((pass) => {
      const offer = pass.offer_version_id ? offerMap.get(pass.offer_version_id as string) : null;
      return pushSingleWalletPassUpdate({
        db,
        business,
        ...(publicOrigin !== undefined ? { publicOrigin } : {}),
        ...(overrideEnv !== undefined ? { overrideEnv } : {}),
        pass: {
          serial: pass.serial as string,
          walletSerial: pass.wallet_serial as string,
          programType: pass.program_type as "stamp" | "points" | "coupon_morph",
          stamps: Number(pass.stamps ?? 0),
          points: Number(pass.points ?? 0),
          morphed: Boolean(pass.morphed),
          targetStamps: offer?.target_stamps ?? business.target_stamps ?? 8,
          offerEn: offer?.reward_title_en || business.offer_en || "Special Reward",
          offerAr: offer?.reward_title_ar || business.offer_ar || null,
          preferredLang: pass.preferred_lang === "ar" ? "ar" : "en",
          allowGeoAlerts: pass.allow_geo_alerts !== false,
          silent: true,
        },
      });
    }),
  );

  const synced = results.filter((r) => r.synced).length;
  return { synced, failed: results.length - synced };
}

export async function retryFailedWalletSyncs(
  businessId?: string,
  overrideEnv?: Record<string, string | undefined>,
  publicOrigin?: string,
): Promise<{ checkedBusinesses: number; synced: number; failed: number }> {
  const db = createAdminSupabaseClient(overrideEnv);
  if (!db) {
    throw new Error("Server Supabase admin configuration is incomplete");
  }

  let bizIds: string[] = [];
  if (businessId) {
    bizIds = [businessId];
  } else {
    const { data: failedRows } = await db
      .from("pass_instances")
      .select("business_id")
      .eq("wallet_sync_status", "failed")
      .not("wallet_serial", "is", null)
      .limit(200);
    bizIds = Array.from(
      new Set((failedRows ?? []).map((r) => String(r.business_id)).filter(Boolean)),
    );
  }

  if (bizIds.length === 0) {
    return { checkedBusinesses: 0, synced: 0, failed: 0 };
  }

  const { data: businesses } = await db
    .from("businesses")
    .select(BUSINESS_BRANDING_COLUMNS)
    .in("id", bizIds);

  let synced = 0;
  let failed = 0;
  for (const biz of businesses ?? []) {
    const out = await pushSilentPassUpdatesForBusinessServer({
      db,
      business: biz as WalletBusinessBrandingRow,
      onlyFailed: true,
      ...(publicOrigin !== undefined ? { publicOrigin } : {}),
      ...(overrideEnv !== undefined ? { overrideEnv } : {}),
    });
    synced += out.synced;
    failed += out.failed;
  }

  return { checkedBusinesses: (businesses ?? []).length, synced, failed };
}
