import { createAdminSupabaseClient, getFoodusPartnerSecret } from "./server-supabase.ts";
import {
  pushSilentPassUpdatesForBusinessServer,
  pushSingleWalletPassUpdate,
  retryFailedWalletSyncs,
} from "./wallet-sync.server.ts";
import { dispatchPartnerRequest, type PartnerApiDeps } from "./partner-core.ts";

type RuntimeEnv = Record<string, string | undefined>;

const BUSINESS_COLUMNS =
  "id,foodus_tenant_id,slug,name_ar,name_en,logo_url,brand_color,accent_color,program_type,offer_ar,offer_en,target_stamps,sar_per_point,points_per_reward,custom_domain,template_id,status,design_version";

interface BusinessRow {
  id: string;
  foodus_tenant_id: string | null;
  slug: string;
  name_ar: string | null;
  name_en: string | null;
  logo_url: string | null;
  brand_color: string | null;
  accent_color: string | null;
  program_type: "stamp" | "points" | "coupon_morph";
  offer_ar: string | null;
  offer_en: string | null;
  target_stamps: number | null;
  sar_per_point: number | null;
  points_per_reward: number | null;
  custom_domain: string | null;
  template_id: string | null;
  status: string;
  design_version: number | null;
}

function requireAdminDb(overrideEnv?: RuntimeEnv) {
  const db = createAdminSupabaseClient(overrideEnv);
  if (!db) {
    throw new Error("Server Supabase admin configuration is incomplete");
  }
  return db;
}

async function fetchLinkedBusiness(
  db: NonNullable<ReturnType<typeof createAdminSupabaseClient>>,
  foodusTenantId: string,
): Promise<BusinessRow | null> {
  const { data } = await db
    .from("businesses")
    .select(BUSINESS_COLUMNS)
    .eq("foodus_tenant_id", foodusTenantId.trim())
    .maybeSingle();
  return (data as BusinessRow | null) ?? null;
}

function resolvePublicOrigin(request: Request): string {
  const url = new URL(request.url);
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? url.host;
  return `${proto}://${host}`;
}

export async function handlePartnerApiRequest(
  request: Request,
  env?: unknown,
): Promise<Response> {
  const overrideEnv =
    env && typeof env === "object" ? (env as RuntimeEnv) : undefined;
  const publicOrigin = resolvePublicOrigin(request);

  const deps: PartnerApiDeps = {
    secret: getFoodusPartnerSecret(overrideEnv),
    publicOrigin,

    async linkTenant(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_link_tenant", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _slug: input.slug,
        _name_en: input.name_en,
        _name_ar: input.name_ar ?? null,
        _status: input.status,
        _branches: input.branches,
      });
      if (error || !data) throw new Error(error?.message ?? "Failed to link tenant");
      const res = data as Record<string, unknown>;
      return {
        ...res,
        join_url: `${publicOrigin}/join/${encodeURIComponent(String(res["slug"] ?? input.slug))}`,
      };
    },

    async getProgram(foodusTenantId) {
      const db = requireAdminDb(overrideEnv);
      const biz = await fetchLinkedBusiness(db, foodusTenantId);
      if (!biz) return null;

      const { data: lifecycle, error: lcErr } = await db.rpc(
        "partner_get_offer_lifecycle_summary",
        { _foodus_tenant_id: foodusTenantId },
      );
      if (lcErr) throw new Error(lcErr.message);

      const lc = (lifecycle ?? {}) as Record<string, unknown>;
      const currentOffer = (lc["current_offer"] ?? null) as Record<string, unknown> | null;
      const target = Number(currentOffer?.["target_stamps"] ?? biz.target_stamps ?? 8);

      return {
        business_id: biz.id,
        foodus_tenant_id: biz.foodus_tenant_id,
        slug: biz.slug,
        status: biz.status,
        join_url: `${publicOrigin}/join/${encodeURIComponent(biz.slug)}`,
        program_type: biz.program_type,
        supported_programs: ["stamp"],
        branding: {
          name_en: biz.name_en,
          name_ar: biz.name_ar,
          brand_color: biz.brand_color,
          accent_color: biz.accent_color,
          logo_url: biz.logo_url,
          template_id: biz.template_id,
          design_version: biz.design_version ?? 1,
        },
        active_offer: currentOffer ?? {
          version: 1,
          mode: biz.program_type,
          target_stamps: target,
          reward_title_en: biz.offer_en,
          reward_title_ar: biz.offer_ar,
        },
        lifecycle_summary: lc,
        editable_fields: {
          cosmetic: ["name_en", "name_ar", "brand_color", "accent_color", "logo_url", "template_id"],
          offer_rules: ["target_stamps", "reward_title_en", "reward_title_ar"],
        },
      };
    },

    async updateCosmetic(foodusTenantId, input) {
      const db = requireAdminDb(overrideEnv);
      const biz = await fetchLinkedBusiness(db, foodusTenantId);
      if (!biz) throw new Error("Linked PointPass tenant not found");

      const nextDesignVersion = (Number(biz.design_version) || 1) + 1;
      const patch: Record<string, unknown> = { design_version: nextDesignVersion };
      if (input.name_en !== undefined) patch["name_en"] = input.name_en;
      if (input.name_ar !== undefined) patch["name_ar"] = input.name_ar;
      if (input.brand_color !== undefined) patch["brand_color"] = input.brand_color;
      if (input.accent_color !== undefined) patch["accent_color"] = input.accent_color;
      if (input.logo_url !== undefined) patch["logo_url"] = input.logo_url;
      if (input.template_id !== undefined) patch["template_id"] = input.template_id;

      const { error: updateErr } = await db.from("businesses").update(patch).eq("id", biz.id);
      if (updateErr) throw new Error(updateErr.message);

      const updatedBiz: BusinessRow = {
        ...biz,
        name_en: (patch["name_en"] as string | undefined) ?? biz.name_en,
        name_ar: (patch["name_ar"] as string | undefined) ?? biz.name_ar,
        brand_color: (patch["brand_color"] as string | undefined) ?? biz.brand_color,
        accent_color: (patch["accent_color"] as string | undefined) ?? biz.accent_color,
        logo_url:
          patch["logo_url"] !== undefined ? (patch["logo_url"] as string | null) : biz.logo_url,
        template_id:
          patch["template_id"] !== undefined
            ? (patch["template_id"] as string | null)
            : biz.template_id,
        design_version: nextDesignVersion,
      };

      const syncResult = await pushSilentPassUpdatesForBusinessServer({
        db,
        business: updatedBiz,
        publicOrigin,
        ...(overrideEnv !== undefined ? { overrideEnv } : {}),
      });

      return {
        business_id: biz.id,
        design_version: nextDesignVersion,
        synced_passes: syncResult.synced,
        failed_passes: syncResult.failed,
      };
    },

    async publishOfferVersion(foodusTenantId, input) {
      const db = requireAdminDb(overrideEnv);
      const { data: pubData, error: pubErr } = await db.rpc("partner_publish_offer_version", {
        _foodus_tenant_id: foodusTenantId,
        _target_stamps: input.target_stamps,
        _reward_title_en: input.reward_title_en ?? null,
        _reward_title_ar: input.reward_title_ar ?? null,
      });
      if (pubErr || !pubData) {
        throw new Error(pubErr?.message ?? "Failed to publish new offer version");
      }

      const res = pubData as {
        business_id: string;
        offer_version_id: string;
        version: number;
        target_stamps: number;
        reward_title_en: string | null;
        reward_title_ar: string | null;
        migrated_count: number;
        legacy_protected_count: number;
        migrated_pass_ids?: string[];
      };

      const hasCosmeticPatch =
        input.name_en !== undefined ||
        input.name_ar !== undefined ||
        input.brand_color !== undefined ||
        input.accent_color !== undefined ||
        input.logo_url !== undefined ||
        input.template_id !== undefined;

      if (hasCosmeticPatch) {
        const biz = await fetchLinkedBusiness(db, foodusTenantId);
        if (biz) {
          const nextDesignVersion = (Number(biz.design_version) || 1) + 1;
          const patch: Record<string, unknown> = { design_version: nextDesignVersion };
          if (input.name_en !== undefined) patch["name_en"] = input.name_en;
          if (input.name_ar !== undefined) patch["name_ar"] = input.name_ar;
          if (input.brand_color !== undefined) patch["brand_color"] = input.brand_color;
          if (input.accent_color !== undefined) patch["accent_color"] = input.accent_color;
          if (input.logo_url !== undefined) patch["logo_url"] = input.logo_url;
          if (input.template_id !== undefined) patch["template_id"] = input.template_id;
          await db.from("businesses").update(patch).eq("id", biz.id);
        }
      }

      let syncedPasses = 0;
      let failedPasses = 0;
      const bizAfter = await fetchLinkedBusiness(db, foodusTenantId);
      if (bizAfter && res.migrated_pass_ids && res.migrated_pass_ids.length > 0) {
        const sync = await pushSilentPassUpdatesForBusinessServer({
          db,
          business: bizAfter,
          passIds: res.migrated_pass_ids,
          publicOrigin,
          ...(overrideEnv !== undefined ? { overrideEnv } : {}),
        });
        syncedPasses = sync.synced;
        failedPasses = sync.failed;
      }

      return {
        offer_version_id: res.offer_version_id,
        version: res.version,
        target_stamps: res.target_stamps,
        reward_title_en: res.reward_title_en,
        reward_title_ar: res.reward_title_ar,
        migrated_count: res.migrated_count,
        legacy_protected_count: res.legacy_protected_count,
        synced_passes: syncedPasses,
        failed_passes: failedPasses,
      };
    },

    async lookupCustomer(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_lookup_customer", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _query: input.query,
      });
      if (error || !data) throw new Error(error?.message ?? "Lookup failed");
      return data as Record<string, unknown>;
    },

    async recordVisit(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_record_visit", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _foodus_branch_id: input.foodus_branch_id ?? null,
        _external_staff_id: input.external_staff_id ?? null,
        _lookup_or_phone: input.lookup_or_phone,
        _external_order_id: input.external_order_id ?? null,
        _amount_halalas: input.amount_halalas,
        _channel: input.channel,
        _idempotency_key: input.idempotency_key ?? null,
      });
      if (error || !data) throw new Error(error?.message ?? "Failed to record visit");
      const res = data as Record<string, unknown>;

      let walletSync: { synced: boolean; status: number; error: string | null } | null = null;
      if (
        res["reward_awarded"] === true &&
        res["idempotent_replay"] !== true &&
        typeof res["wallet_serial"] === "string" &&
        typeof res["pass_serial"] === "string"
      ) {
        const biz = await fetchLinkedBusiness(db, input.foodus_tenant_id);
        if (biz) {
          walletSync = await pushSingleWalletPassUpdate({
            db,
            business: biz,
            publicOrigin,
            ...(overrideEnv !== undefined ? { overrideEnv } : {}),
            pass: {
              serial: res["pass_serial"],
              walletSerial: res["wallet_serial"],
              programType: (res["program_type"] as "stamp" | "points" | "coupon_morph") ?? "stamp",
              stamps: Number(res["balance"] ?? 0),
              points: res["program_type"] === "points" ? Number(res["balance"] ?? 0) : 0,
              targetStamps: Number(res["target"] ?? biz.target_stamps ?? 8),
              offerEn: String(res["offer_title_en"] ?? biz.offer_en ?? "Special Reward"),
              offerAr: (res["offer_title_ar"] as string | null | undefined) ?? biz.offer_ar,
              preferredLang: res["preferred_lang"] === "ar" ? "ar" : "en",
              allowGeoAlerts: res["allow_geo_alerts"] !== false,
              unlockedRewardsCount: Number(res["unlocked_rewards_count"] ?? 0),
            },
          });
        }
      }

      return { ...res, wallet_sync: walletSync };
    },

    async redeemReward(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_redeem_reward", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _foodus_branch_id: input.foodus_branch_id ?? null,
        _external_staff_id: input.external_staff_id ?? null,
        _pass_serial: input.pass_serial,
        _reward_id: input.reward_id ?? null,
        _idempotency_key: input.idempotency_key ?? null,
      });
      if (error || !data) throw new Error(error?.message ?? "Failed to redeem reward");
      const res = data as Record<string, unknown>;

      let walletSync: { synced: boolean; status: number; error: string | null } | null = null;
      if (
        res["idempotent_replay"] !== true &&
        typeof res["wallet_serial"] === "string" &&
        typeof res["pass_serial"] === "string"
      ) {
        const biz = await fetchLinkedBusiness(db, input.foodus_tenant_id);
        if (biz) {
          walletSync = await pushSingleWalletPassUpdate({
            db,
            business: biz,
            publicOrigin,
            ...(overrideEnv !== undefined ? { overrideEnv } : {}),
            pass: {
              serial: res["pass_serial"],
              walletSerial: res["wallet_serial"],
              programType: (res["program_type"] as "stamp" | "points" | "coupon_morph") ?? "stamp",
              stamps: Number(res["balance"] ?? 0),
              points: res["program_type"] === "points" ? Number(res["balance"] ?? 0) : 0,
              targetStamps: Number(res["target"] ?? biz.target_stamps ?? 8),
              offerEn: String(res["offer_title_en"] ?? biz.offer_en ?? "Special Reward"),
              offerAr: (res["offer_title_ar"] as string | null | undefined) ?? biz.offer_ar,
              preferredLang: res["preferred_lang"] === "ar" ? "ar" : "en",
              allowGeoAlerts: res["allow_geo_alerts"] !== false,
              unlockedRewardsCount: Number(res["unlocked_rewards_count"] ?? 0),
            },
          });
        }
      }

      return { ...res, wallet_sync: walletSync };
    },

    async undoAction(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_undo_action", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _external_staff_id: input.external_staff_id ?? null,
        _ledger_id: input.ledger_id,
      });
      if (error || !data) throw new Error(error?.message ?? "Failed to undo action");
      const res = data as Record<string, unknown>;

      let walletSync: { synced: boolean; status: number; error: string | null } | null = null;
      if (typeof res["wallet_serial"] === "string" && typeof res["pass_serial"] === "string") {
        const biz = await fetchLinkedBusiness(db, input.foodus_tenant_id);
        if (biz) {
          walletSync = await pushSingleWalletPassUpdate({
            db,
            business: biz,
            publicOrigin,
            ...(overrideEnv !== undefined ? { overrideEnv } : {}),
            pass: {
              serial: res["pass_serial"],
              walletSerial: res["wallet_serial"],
              programType: (res["program_type"] as "stamp" | "points" | "coupon_morph") ?? "stamp",
              stamps: Number(res["balance"] ?? 0),
              targetStamps: Number(res["target"] ?? biz.target_stamps ?? 8),
              offerEn: String(res["offer_title_en"] ?? biz.offer_en ?? "Special Reward"),
              offerAr: (res["offer_title_ar"] as string | null | undefined) ?? biz.offer_ar,
              preferredLang: res["preferred_lang"] === "ar" ? "ar" : "en",
              allowGeoAlerts: res["allow_geo_alerts"] !== false,
              unlockedRewardsCount: Number(res["unlocked_rewards_count"] ?? 0),
              silent: true,
            },
          });
        }
      }

      return { ...res, wallet_sync: walletSync };
    },

    async issueRecoveryLink(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_issue_recovery_link", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _query: input.query,
        _external_staff_id: input.external_staff_id ?? null,
      });
      if (error || !data) throw new Error(error?.message ?? "Failed to issue recovery link");
      return data as Record<string, unknown>;
    },

    async listCustomers(input) {
      const db = requireAdminDb(overrideEnv);
      const { data, error } = await db.rpc("partner_list_customers", {
        _foodus_tenant_id: input.foodus_tenant_id,
        _phones: input.phones,
      });
      if (error) throw new Error(error.message);
      return Array.isArray(data) ? (data as Array<Record<string, unknown>>) : [];
    },

    async retryWalletSync(foodusTenantId) {
      const db = requireAdminDb(overrideEnv);
      let businessId: string | undefined;
      if (foodusTenantId) {
        const biz = await fetchLinkedBusiness(db, foodusTenantId);
        if (!biz) throw new Error("Linked PointPass tenant not found");
        businessId = biz.id;
      }
      return retryFailedWalletSyncs(businessId, overrideEnv, publicOrigin);
    },
  };

  return dispatchPartnerRequest(request, deps);
}
