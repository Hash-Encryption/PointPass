import { z } from "zod";
import { normalizePhoneNumber } from "./wallet-tier.ts";

export interface PartnerAuthResult {
  ok: boolean;
  status: 200 | 401 | 503;
  error: string | null;
}

/** Constant-time string comparison using Web Crypto / byte XOR (no Node-only dependency). */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const len = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < len; i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

async function computeHmacSha256Hex(secret: string, payload: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function verifyPartnerAuth(
  request: Request,
  configuredSecret: string | undefined,
  rawBody = "",
): Promise<PartnerAuthResult> {
  const secret = configuredSecret?.trim();
  if (!secret) {
    return { ok: false, status: 503, error: "FOODUS_PARTNER_SECRET is not configured" };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  if (authHeader.startsWith("Bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token.length > 0 && constantTimeEqual(token, secret)) {
      return { ok: true, status: 200, error: null };
    }
  }

  const sigHeader = (request.headers.get("x-partner-signature") ?? "").trim().toLowerCase();
  if (sigHeader) {
    const cleanSig = sigHeader.startsWith("sha256=") ? sigHeader.slice(7) : sigHeader;
    const expected = await computeHmacSha256Hex(secret, rawBody);
    if (constantTimeEqual(cleanSig, expected)) {
      return { ok: true, status: 200, error: null };
    }
  }

  return { ok: false, status: 401, error: "Unauthorized partner request" };
}

export function buildProgressLabels(params: {
  programType: string;
  balance: number;
  target: number;
  unlockedRewardsCount?: number;
  hasCard?: boolean;
}): { progress_label_en: string; progress_label_ar: string } {
  const unlocked = params.unlockedRewardsCount ?? 0;
  if (params.hasCard === false) {
    return {
      progress_label_en: "No wallet card yet",
      progress_label_ar: "لا توجد بطاقة ولاء بعد",
    };
  }
  if (unlocked > 0) {
    return {
      progress_label_en:
        unlocked === 1 ? "1 reward ready to redeem" : `${unlocked} rewards ready to redeem`,
      progress_label_ar:
        unlocked === 1 ? "مكافأة جاهزة للاستبدال" : `${unlocked} مكافآت جاهزة للاستبدال`,
    };
  }
  if (params.programType === "points") {
    return {
      progress_label_en: `${params.balance} / ${params.target} pts`,
      progress_label_ar: `${params.balance} / ${params.target} نقطة`,
    };
  }
  return {
    progress_label_en: `${params.balance} / ${params.target} stamps`,
    progress_label_ar: `${params.balance} / ${params.target} أختام`,
  };
}

export function enrichProgramAgnosticResponse<T extends Record<string, unknown>>(
  raw: T,
): T & {
  program_type: string;
  supported_programs: string[];
  balance: number;
  target: number;
  progress_label_en: string;
  progress_label_ar: string;
  can_redeem: boolean;
  is_legacy_offer: boolean;
  unlocked_rewards: unknown[];
  last_undoable_ledger_id: string | null;
} {
  const programType = String(raw["program_type"] ?? "stamp");
  const balance = Number(raw["balance"] ?? 0);
  const target = Number(raw["target"] ?? 8);
  const hasCard = raw["has_card"] === undefined ? true : Boolean(raw["has_card"]);
  const unlockedRewards = Array.isArray(raw["unlocked_rewards"]) ? raw["unlocked_rewards"] : [];
  const unlockedCount = Number(raw["unlocked_rewards_count"] ?? unlockedRewards.length);
  const labels = buildProgressLabels({
    programType,
    balance,
    target,
    unlockedRewardsCount: unlockedCount,
    hasCard,
  });

  return {
    ...raw,
    program_type: programType,
    supported_programs: Array.isArray(raw["supported_programs"])
      ? (raw["supported_programs"] as string[])
      : ["stamp"],
    balance,
    target,
    progress_label_en: labels.progress_label_en,
    progress_label_ar: labels.progress_label_ar,
    can_redeem: Boolean(raw["can_redeem"]),
    is_legacy_offer: Boolean(raw["is_legacy_offer"]),
    unlocked_rewards: unlockedRewards,
    last_undoable_ledger_id:
      typeof raw["last_undoable_ledger_id"] === "string" ? raw["last_undoable_ledger_id"] : null,
  };
}

// ============================================================================
// Request Validation Schemas
// ============================================================================

export const partnerLinkTenantSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  slug: z.string().trim().min(1).max(80),
  name_en: z.string().trim().min(1).max(120),
  name_ar: z.string().trim().max(120).nullable().optional(),
  status: z.enum(["active", "inactive"]).optional().default("active"),
  branches: z
    .array(
      z.object({
        foodus_branch_id: z.string().trim().min(1).max(128),
        code: z.string().trim().max(80).optional(),
        name_en: z.string().trim().min(1).max(120),
        name_ar: z.string().trim().max(120).nullable().optional(),
        address_en: z.string().trim().max(250).nullable().optional(),
        address_ar: z.string().trim().max(250).nullable().optional(),
        phone: z.string().trim().max(40).nullable().optional(),
        status: z.enum(["active", "inactive"]).optional().default("active"),
      }),
    )
    .optional()
    .default([]),
});

export const partnerCosmeticSchema = z
  .object({
    name_en: z.string().trim().max(120).optional(),
    name_ar: z.string().trim().max(120).optional(),
    brand_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    accent_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    logo_url: z.string().max(500).nullable().optional(),
    template_id: z.string().max(250).nullable().optional(),
  })
  .refine(
    (d) =>
      d.name_en !== undefined ||
      d.name_ar !== undefined ||
      d.brand_color !== undefined ||
      d.accent_color !== undefined ||
      d.logo_url !== undefined ||
      d.template_id !== undefined,
    { message: "At least one cosmetic field is required" },
  );

export const partnerOfferVersionSchema = z
  .object({
    target_stamps: z.number().int().min(1).max(30),
    reward_title_en: z.string().trim().max(200).nullable().optional(),
    reward_title_ar: z.string().trim().max(200).nullable().optional(),
    name_en: z.string().trim().max(120).optional(),
    name_ar: z.string().trim().max(120).optional(),
    brand_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    accent_color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    logo_url: z.string().max(500).nullable().optional(),
    template_id: z.string().max(250).nullable().optional(),
  })
  .refine((d) => Boolean(d.reward_title_en?.trim() || d.reward_title_ar?.trim()), {
    message: "At least one reward title (English or Arabic) is required",
  });

export const partnerLookupSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  query: z.string().trim().min(1).max(256),
});

export const partnerVisitSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  foodus_branch_id: z.string().trim().max(128).nullable().optional(),
  external_staff_id: z.string().trim().max(128).nullable().optional(),
  lookup_or_phone: z.string().trim().min(1).max(256),
  external_order_id: z.string().trim().max(128).nullable().optional(),
  amount_halalas: z.number().int().min(0).max(100_000_000).optional().default(0),
  channel: z.enum(["pos", "web", "qr", "manual"]).optional().default("pos"),
  idempotency_key: z.string().trim().min(1).max(128).nullable().optional(),
});

export const partnerRedeemSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  foodus_branch_id: z.string().trim().max(128).nullable().optional(),
  external_staff_id: z.string().trim().max(128).nullable().optional(),
  pass_serial: z.string().trim().min(1).max(128),
  reward_id: z.string().uuid().nullable().optional(),
  idempotency_key: z.string().trim().min(1).max(128).nullable().optional(),
});

export const partnerUndoSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  external_staff_id: z.string().trim().max(128).nullable().optional(),
  ledger_id: z.string().uuid(),
});

export const partnerRecoveryLinkSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  query: z.string().trim().min(1).max(256),
  external_staff_id: z.string().trim().max(128).nullable().optional(),
});

export const partnerCustomersSummarySchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128),
  phones: z.array(z.string().trim().min(1).max(64)).max(500),
});

export const partnerRetryWalletSyncSchema = z.object({
  foodus_tenant_id: z.string().trim().min(1).max(128).optional(),
});

// ============================================================================
// Pure Dispatcher (Injectable Dependencies for Production & Unit Tests)
// ============================================================================

export interface PartnerApiDeps {
  secret: string | undefined;
  publicOrigin: string;
  linkTenant: (input: z.infer<typeof partnerLinkTenantSchema>) => Promise<Record<string, unknown>>;
  getProgram: (foodusTenantId: string) => Promise<Record<string, unknown> | null>;
  updateCosmetic: (
    foodusTenantId: string,
    input: z.infer<typeof partnerCosmeticSchema>,
  ) => Promise<Record<string, unknown>>;
  publishOfferVersion: (
    foodusTenantId: string,
    input: z.infer<typeof partnerOfferVersionSchema>,
  ) => Promise<Record<string, unknown>>;
  lookupCustomer: (input: z.infer<typeof partnerLookupSchema>) => Promise<Record<string, unknown>>;
  recordVisit: (input: z.infer<typeof partnerVisitSchema>) => Promise<Record<string, unknown>>;
  redeemReward: (input: z.infer<typeof partnerRedeemSchema>) => Promise<Record<string, unknown>>;
  undoAction: (input: z.infer<typeof partnerUndoSchema>) => Promise<Record<string, unknown>>;
  issueRecoveryLink: (
    input: z.infer<typeof partnerRecoveryLinkSchema>,
  ) => Promise<Record<string, unknown>>;
  listCustomers: (
    input: z.infer<typeof partnerCustomersSummarySchema>,
  ) => Promise<Array<Record<string, unknown>>>;
  retryWalletSync: (foodusTenantId?: string) => Promise<Record<string, unknown>>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export async function dispatchPartnerRequest(
  request: Request,
  deps: PartnerApiDeps,
): Promise<Response> {
  const rawBody = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
  const auth = await verifyPartnerAuth(request, deps.secret, rawBody);
  if (!auth.ok) {
    return jsonResponse({ ok: false, error: auth.error }, auth.status);
  }

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method.toUpperCase();

  let parsedBody: unknown = undefined;
  if (method !== "GET" && method !== "HEAD" && rawBody.trim().length > 0) {
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return jsonResponse({ ok: false, error: "Invalid JSON body" }, 400);
    }
  }

  try {
    // 1. POST /api/partner/tenants/link
    if (method === "POST" && path === "/api/partner/tenants/link") {
      const input = partnerLinkTenantSchema.parse(parsedBody);
      const data = await deps.linkTenant(input);
      return jsonResponse({ ok: true, data }, 200);
    }

    // 2. GET /api/partner/tenants/:foodusTenantId/program
    const programMatch = path.match(/^\/api\/partner\/tenants\/([^/]+)\/program$/);
    if (method === "GET" && programMatch?.[1]) {
      const tenantId = decodeURIComponent(programMatch[1]);
      const data = await deps.getProgram(tenantId);
      if (!data) {
        return jsonResponse({ ok: false, error: "Linked tenant not found" }, 404);
      }
      return jsonResponse({ ok: true, data }, 200);
    }

    // 3. PATCH /api/partner/tenants/:foodusTenantId/cosmetic
    const cosmeticMatch = path.match(/^\/api\/partner\/tenants\/([^/]+)\/cosmetic$/);
    if (method === "PATCH" && cosmeticMatch?.[1]) {
      const tenantId = decodeURIComponent(cosmeticMatch[1]);
      const input = partnerCosmeticSchema.parse(parsedBody);
      const data = await deps.updateCosmetic(tenantId, input);
      return jsonResponse({ ok: true, data }, 200);
    }

    // 4. POST /api/partner/tenants/:foodusTenantId/offer-version
    const offerMatch = path.match(/^\/api\/partner\/tenants\/([^/]+)\/offer-version$/);
    if (method === "POST" && offerMatch?.[1]) {
      const tenantId = decodeURIComponent(offerMatch[1]);
      const input = partnerOfferVersionSchema.parse(parsedBody);
      const data = await deps.publishOfferVersion(tenantId, input);
      return jsonResponse({ ok: true, data }, 200);
    }

    // 5. POST /api/partner/lookup
    if (method === "POST" && path === "/api/partner/lookup") {
      const input = partnerLookupSchema.parse(parsedBody);
      const raw = await deps.lookupCustomer(input);
      return jsonResponse({ ok: true, data: enrichProgramAgnosticResponse(raw) }, 200);
    }

    // 6. POST /api/partner/visits
    if (method === "POST" && path === "/api/partner/visits") {
      const input = partnerVisitSchema.parse(parsedBody);
      const raw = await deps.recordVisit(input);
      return jsonResponse({ ok: true, data: enrichProgramAgnosticResponse(raw) }, 200);
    }

    // 7. POST /api/partner/redeem
    if (method === "POST" && path === "/api/partner/redeem") {
      const input = partnerRedeemSchema.parse(parsedBody);
      const raw = await deps.redeemReward(input);
      return jsonResponse({ ok: true, data: enrichProgramAgnosticResponse(raw) }, 200);
    }

    // 8. POST /api/partner/undo
    if (method === "POST" && path === "/api/partner/undo") {
      const input = partnerUndoSchema.parse(parsedBody);
      const raw = await deps.undoAction(input);
      return jsonResponse({ ok: true, data: enrichProgramAgnosticResponse(raw) }, 200);
    }

    // 9. POST /api/partner/recovery-link
    if (method === "POST" && path === "/api/partner/recovery-link") {
      const input = partnerRecoveryLinkSchema.parse(parsedBody);
      const data = await deps.issueRecoveryLink(input);
      const token = typeof data["token"] === "string" ? data["token"] : null;
      return jsonResponse(
        {
          ok: true,
          data: {
            ...data,
            recovery_url: token ? `${deps.publicOrigin}/recover/${encodeURIComponent(token)}` : null,
          },
        },
        200,
      );
    }

    // 10. POST /api/partner/customers/summary
    if (method === "POST" && path === "/api/partner/customers/summary") {
      const input = partnerCustomersSummarySchema.parse(parsedBody);
      const normalizedPhones = input.phones
        .map((p) => normalizePhoneNumber(p) ?? p)
        .filter((p): p is string => Boolean(p));
      const customers = await deps.listCustomers({ ...input, phones: normalizedPhones });
      return jsonResponse({ ok: true, data: { customers } }, 200);
    }

    // 11. POST /api/partner/wallet-sync/retry
    if (method === "POST" && path === "/api/partner/wallet-sync/retry") {
      const input = partnerRetryWalletSyncSchema.parse(parsedBody ?? {});
      const data = await deps.retryWalletSync(input.foodus_tenant_id);
      return jsonResponse({ ok: true, data }, 200);
    }

    return jsonResponse({ ok: false, error: "Partner endpoint not found" }, 404);
  } catch (err) {
    if (err instanceof z.ZodError) {
      return jsonResponse(
        {
          ok: false,
          error: "Validation failed",
          issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        },
        400,
      );
    }
    const message = err instanceof Error ? err.message : "Partner API request failed";
    const status = /not found/i.test(message)
      ? 404
      : /expired|insufficient|must download|already been undone|cannot be undone|required|invalid/i.test(
            message,
          )
        ? 400
        : 500;
    return jsonResponse({ ok: false, error: message }, status);
  }
}
