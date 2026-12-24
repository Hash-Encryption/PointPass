import {
  clampTargetStamps,
  detectPresetFromHex,
  finalIconToEmoji,
  FREE_TIER_PRESETS,
  iconToEmoji,
  nearestFreeColorPreset,
  WALLET_COLOR_PRESETS,
  type FinalStampIconKey,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "./wallet-tier.ts";
import { resolveBilingualText } from "./bilingual.ts";

export type { StripStyle, WalletColorPreset, WalletTierMode };

export type WalletPassState = {
  serial: string;
  businessName: string;
  offer: string;
  offerAr?: string | null | undefined;
  programType: "stamp" | "points" | "coupon_morph";
  stamps: number;
  points: number;
  morphed: boolean;
  targetStamps: number;
  unlockedRewardsCount?: number | undefined;
  preferredLang?: "en" | "ar" | null | undefined;
  silent?: boolean | undefined;
  allowGeoAlerts?: boolean | undefined;
  locations?:
    Array<{ latitude: number; longitude: number; relevantText?: string }> | null | undefined;
  notification?: string;
  brandColor?: string | null | undefined;
  accentColor?: string | null | undefined;
  stripDataUri?: string | null | undefined;
  stripUrl?: string | null | undefined;
  logoUrl?: string | null | undefined;
  stampIcon?: string | null | undefined;
  finalStampIcon?: FinalStampIconKey | null | undefined;
  colorPreset?: WalletColorPreset | null | undefined;
  stripStyle?: StripStyle | null | undefined;
  tierMode?: WalletTierMode | null | undefined;
};

export function resolveColorPreset(
  brandColor?: string | null,
  accentColor?: string | null,
): WalletColorPreset {
  const fromAccent = detectPresetFromHex(accentColor);
  const fromBrand = detectPresetFromHex(brandColor);

  // If accentColor has a distinct hue and brandColor is dark/neutral, prioritize accentColor!
  if (fromAccent) {
    if (!brandColor || !fromBrand) return fromAccent;
    const r = parseInt(brandColor.slice(1, 3), 16) / 255;
    const g = parseInt(brandColor.slice(3, 5), 16) / 255;
    const b = parseInt(brandColor.slice(5, 7), 16) / 255;
    const l = (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
    if (l < 0.35) return fromAccent;
  }

  if (fromBrand) return nearestFreeColorPreset(brandColor);
  if (fromAccent) return fromAccent;
  return nearestFreeColorPreset(brandColor);
}

export interface FormatFreeStampProgressOptions {
  stampEmoji?: string | null | undefined;
  finalEmoji?: string | null | undefined;
  unlockedEmoji?: string | null | undefined;
  emptyEmoji?: string | null | undefined;
}

/**
 * Formats Free-tier (WalletWallet Free) stamp progress text with zero duplication:
 * - 1-8 stamps: single row of emoji slots, final slot is reward icon (🎁 or unlockedEmoji when full)
 * - 9-16 stamps: balanced 2-row split with `\n` (`Math.ceil(total / 2)` on line 1)
 * - 17+ stamps: 10-segment `▰`/`▱` bar, clamped to >= 1 filled whenever `stamps > 0`
 */
export function formatFreeStampProgress(
  stamps: number,
  total: number,
  options?: FormatFreeStampProgressOptions,
): string {
  const safeTotal = Math.max(1, Math.round(total || 1));
  const safeStamps = Math.max(0, Math.min(safeTotal, Math.round(stamps || 0)));

  if (safeTotal >= 17) {
    let filled = 0;
    if (safeStamps >= safeTotal) {
      filled = 10;
    } else if (safeStamps > 0) {
      filled = Math.max(1, Math.min(9, Math.round((safeStamps / safeTotal) * 10)));
    }
    return "▰".repeat(filled) + "▱".repeat(10 - filled);
  }

  const stampEmoji = options?.stampEmoji || "⭐";
  const finalEmoji = options?.finalEmoji || "🎁";
  const unlockedEmoji = options?.unlockedEmoji || "🎉";
  const emptyEmoji = options?.emptyEmoji || "⚪";

  const slots = Array.from({ length: safeTotal }, (_, i) => {
    if (i === safeTotal - 1) {
      return safeStamps >= safeTotal ? unlockedEmoji : finalEmoji;
    }
    return i < safeStamps ? stampEmoji : emptyEmoji;
  });

  if (safeTotal <= 8) {
    return slots.join("");
  }

  const row1Len = Math.ceil(safeTotal / 2);
  return `${slots.slice(0, row1Len).join("")}\n${slots.slice(row1Len).join("")}`;
}

/**
 * Maps any saved custom hex color to the nearest WalletWallet Free preset via HSL hue.
 */
export function resolveWalletWalletPreset(hex?: string | null): WalletColorPreset {
  return detectPresetFromHex(hex) ?? "dark";
}

export interface AppleNativePassConfig {
  passTypeIdentifier: string;
  teamIdentifier: string;
  organizationName?: string | undefined;
  webServiceURL?: string | undefined;
  authenticationToken?: string | undefined;
}

export function hasAppleNativeConfig(envMap?: Record<string, string | undefined>): boolean {
  const source =
    envMap ?? (typeof process !== "undefined" ? process.env : undefined);
  return Boolean(source?.["APPLE_PASS_TYPE_ID"] && source?.["APPLE_TEAM_ID"]);
}

function parseHexToRgbTuple(hex?: string | null): [number, number, number] {
  const clean = (hex ?? "").trim().replace(/^#/, "");
  const normalized =
    /^[0-9a-fA-F]{3}$/.test(clean)
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) {
    return [24, 24, 27];
  }
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function rgbTupleToCss([r, g, b]: [number, number, number]): string {
  return `rgb(${r}, ${g}, ${b})`;
}

function getRelativeLuminance([r, g, b]: [number, number, number]): number {
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function getContrastForegroundHex(hex?: string | null): string {
  return getRelativeLuminance(parseHexToRgbTuple(hex)) > 0.45 ? "#111827" : "#FFFFFF";
}

function stripLeadingEmoji(name: string, emoji: string): string {
  const trimmed = name.trim();
  if (emoji && trimmed.startsWith(emoji)) {
    return trimmed.slice(emoji.length).trim() || trimmed;
  }
  return trimmed;
}

export interface CardPreviewInput {
  businessName: string;
  programType: "stamp" | "points" | "coupon_morph";
  stamps: number;
  targetStamps: number;
  points?: number | undefined;
  morphed?: boolean | undefined;
  rewardText: string;
  brandHex?: string | null | undefined;
  accentHex?: string | null | undefined;
  colorPreset?: WalletColorPreset | null | undefined;
  logoUrl?: string | null | undefined;
  stampIcon?: string | null | undefined;
  finalStampIcon?: FinalStampIconKey | null | undefined;
  locale: "en" | "ar";
}

export interface CardPreviewState {
  tier: WalletTierMode;
  colorPreset: WalletColorPreset;
  backgroundHex: string;
  accentHex: string;
  foregroundHex: string;
  showLogoImage: boolean;
  logoText: string;
  stampMode: "text" | "strip";
  freeStampProgress: string;
  rewardAlignment: "start" | "end";
  headerLabel: string;
  headerValue: string;
  remainingLabel: string;
  remainingValue: string;
  rewardLabel: string;
  rewardValue: string;
}

/**
 * Shared frontend preview adapter deriving the exact visual state for Free (WalletWallet Free)
 * vs Pro (Apple Developer native `.pkpass` storeCard) from the same merchant card config.
 */
export function getCardPreviewState(
  input: CardPreviewInput,
  previewTier: WalletTierMode,
): CardPreviewState {
  const isFree = previewTier === "free";
  const isAr = input.locale === "ar";
  const isPoints = input.programType === "points";
  const target = Math.max(1, Math.round(input.targetStamps || 8));
  const stamps = Math.max(0, Math.min(target, Math.round(input.stamps || 0)));
  const remaining = Math.max(0, target - stamps);
  const emoji = iconToEmoji(input.stampIcon || "⭐");
  const finalEmoji = finalIconToEmoji(input.finalStampIcon) ?? "🎁";

  const colorPreset: WalletColorPreset =
    input.colorPreset && FREE_TIER_PRESETS[input.colorPreset]
      ? input.colorPreset
      : resolveWalletWalletPreset(input.brandHex);

  const backgroundHex = isFree
    ? FREE_TIER_PRESETS[colorPreset]
    : input.brandHex && /^#[0-9a-fA-F]{6}$/.test(input.brandHex)
      ? input.brandHex
      : FREE_TIER_PRESETS[colorPreset];

  const accentHex = isFree
    ? WALLET_COLOR_PRESETS[colorPreset].accent
    : input.accentHex || WALLET_COLOR_PRESETS[colorPreset].accent;

  const foregroundHex = getContrastForegroundHex(backgroundHex);
  const rawName = (input.businessName || (isAr ? "متجرك" : "Your Store")).trim();
  const logoText = isFree
    ? emoji && !rawName.startsWith(emoji)
      ? `${emoji} ${rawName}`
      : rawName
    : stripLeadingEmoji(rawName, emoji);

  const freeStampProgress = formatFreeStampProgress(stamps, target, {
    stampEmoji: emoji,
    finalEmoji,
  });

  const pointsValue = input.points ?? stamps * 25;

  return {
    tier: previewTier,
    colorPreset,
    backgroundHex,
    accentHex,
    foregroundHex,
    showLogoImage: !isFree && Boolean(input.logoUrl),
    logoText,
    stampMode: isFree ? "text" : "strip",
    freeStampProgress,
    rewardAlignment: isFree ? "start" : "end",
    headerLabel: isPoints ? (isAr ? "النقاط" : "POINTS") : isAr ? "الأختام" : "STAMPS",
    headerValue: isPoints ? String(pointsValue) : `${stamps}/${target}`,
    remainingLabel: isAr ? "المتبقي" : "REMAINING",
    remainingValue: isAr ? `${remaining} أختام` : `${remaining} left`,
    rewardLabel: isAr ? "المكافأة" : "REWARD",
    rewardValue:
      input.rewardText || (isAr ? "مكافأة بعد اكتمال الأختام" : "Reward upon completion"),
  };
}

const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function stripChangeMessages<T extends { changeMessage?: string }>(
  fields: T[],
  silent?: boolean,
): T[] {
  if (!silent) return fields;
  return fields.map((f) => {
    const copy = { ...f };
    delete copy.changeMessage;
    return copy;
  });
}

/**
 * Builds a 100% WalletWallet Free-tier-compliant pass payload.
 * Strictly uses 6 preset colors, emoji `logoText`, text `primaryFields`, left-aligned
 * secondary fields, and omits all image URLs (`logoURL`, `stripURL`, `thumbnailURL`,
 * `iconURL`), custom `color`, and `locations`.
 */
export function buildWalletWalletFreePayload(state: WalletPassState): Record<string, unknown> {
  const isAr = state.preferredLang === "ar";
  const isSilent = Boolean(state.silent);
  const isPoints = state.programType === "points";
  const isCoupon = state.programType === "coupon_morph" && !state.morphed;
  const target = clampTargetStamps(state.targetStamps, 8);
  const stamps = Math.max(0, state.stamps || 0);
  const emoji = iconToEmoji(state.stampIcon);
  const remainingCount = Math.max(0, target - stamps);
  const effectiveOffer = resolveBilingualText(
    state.offer,
    state.offerAr,
    isAr ? "ar" : "en",
    isAr ? "مكافأة مجانية" : "Special Reward",
  );

  const rawName = (state.businessName || (isAr ? "بطاقة الولاء" : "Loyalty Pass")).trim();
  const logoText = emoji && !rawName.startsWith(emoji) ? `${emoji} ${rawName}` : rawName;

  const colorPreset =
    state.colorPreset && FREE_TIER_PRESETS[state.colorPreset]
      ? state.colorPreset
      : resolveWalletWalletPreset(state.brandColor);

  let headerFields: Array<{ key?: string; label: string; value: string; changeMessage?: string }>;
  let primaryFields: Array<{ key?: string; label: string; value: string; changeMessage?: string }>;
  let secondaryFields: Array<{
    key?: string;
    label: string;
    value: string;
    changeMessage?: string;
  }>;

  if (isPoints) {
    headerFields = [
      {
        key: "points_header",
        label: isAr ? "النقاط" : "POINTS",
        value: String(state.points),
        changeMessage: isAr ? "رصيدك الآن %@ نقطة" : "You now have %@ points",
      },
    ];
    primaryFields = [
      {
        key: "points_primary",
        label: isAr ? "رصيد النقاط" : "POINTS BALANCE",
        value: `${state.points} PTS`,
        changeMessage: isAr ? "رصيدك الآن %@" : "Your balance is now %@",
      },
    ];
    secondaryFields = [
      {
        key: "reward",
        label: isAr ? "المكافأة" : "REWARD",
        value: effectiveOffer,
      },
    ];
  } else if (isCoupon) {
    headerFields = [
      {
        key: "offer_header",
        label: isAr ? "العرض" : "OFFER",
        value: isAr ? "ترحيب" : "WELCOME",
        changeMessage: isAr ? "عرضك الآن %@" : "Your offer is %@",
      },
    ];
    primaryFields = [
      {
        key: "offer_primary",
        label: isAr ? "العرض" : "OFFER",
        value: effectiveOffer,
      },
    ];
    secondaryFields = [
      {
        key: "details",
        label: isAr ? "التفاصيل" : "DETAILS",
        value: isAr
          ? "اعرض البطاقة عند الكاشير للاستبدال وتفعيل الأختام"
          : "Scan at counter to redeem & unlock stamp card",
      },
    ];
  } else {
    headerFields = [
      {
        key: "stamps_header",
        label: isAr ? "الأختام" : "STAMPS",
        value: `${stamps}/${target}`,
        changeMessage: isAr ? "لديك الآن %@ ختم" : "You now have %@ stamps",
      },
    ];

    const finalEmoji = finalIconToEmoji(state.finalStampIcon) ?? "🎁";
    const progressValue = formatFreeStampProgress(stamps, target, {
      stampEmoji: emoji,
      finalEmoji,
    });

    primaryFields = [
      {
        key: "stamps_progress",
        label: isAr ? "تقدم الأختام" : "STAMP PROGRESS",
        value: progressValue,
        changeMessage: isAr ? "لديك الآن %@ ختم" : "You now have %@ stamps",
      },
    ];

    secondaryFields = [
      {
        key: "remaining",
        label: isAr ? "المتبقي" : "REMAINING",
        value: isAr ? `${remainingCount} متبقية` : `${remainingCount} left`,
      },
      {
        key: "reward",
        label: isAr ? "المكافأة" : "REWARD",
        value: effectiveOffer,
      },
    ];
  }

  const backFields = [
    {
      label: isAr ? "الإشعارات" : "NOTIFICATIONS",
      value: isSilent ? " " : (state.notification ?? " "),
      changeMessage: "%@",
    },
    {
      label: isAr ? "رقم البطاقة" : "PASS SERIAL",
      value: state.serial,
    },
  ];

  const isRawUuid = RAW_UUID_RE.test(state.serial.trim());

  const payload: Record<string, unknown> = {
    barcodeValue: state.serial,
    ...(isRawUuid ? {} : { barcodeAltText: state.serial }),
    barcodeFormat: "QR",
    logoText,
    description: isAr
      ? `بطاقة الولاء لـ ${state.businessName}`
      : `Loyalty card for ${state.businessName}`,
    headerFields: stripChangeMessages(headerFields, isSilent),
    primaryFields: stripChangeMessages(primaryFields, isSilent),
    secondaryFields: stripChangeMessages(secondaryFields, isSilent),
    backFields: stripChangeMessages(backFields, isSilent),
    colorPreset,
  };

  if (!isSilent && state.notification) {
    payload["notification"] = state.notification;
  }

  return payload;
}

export const buildBaselineWalletPassPayload = buildWalletWalletFreePayload;

/**
 * Builds an Apple Developer native `.pkpass` `pass.json` storeCard object.
 * Uses custom RGB colors with contrast-aware foreground/label colors, `logoText`
 * without leading emoji, empty `primaryFields` (so text never overlaps `strip.png`),
 * right-aligned `REWARD`, and optional geofenced `locations`.
 */
export function buildAppleNativePassJson(
  state: WalletPassState,
  appleConfig: AppleNativePassConfig,
): Record<string, unknown> {
  const isAr = state.preferredLang === "ar";
  const isSilent = Boolean(state.silent);
  const isPoints = state.programType === "points";
  const isCoupon = state.programType === "coupon_morph" && !state.morphed;
  const target = clampTargetStamps(state.targetStamps, 8);
  const stamps = Math.max(0, state.stamps || 0);
  const remainingCount = Math.max(0, target - stamps);
  const emoji = iconToEmoji(state.stampIcon);
  const effectiveOffer = resolveBilingualText(
    state.offer,
    state.offerAr,
    isAr ? "ar" : "en",
    isAr ? "مكافأة مجانية" : "Special Reward",
  );

  const rawName = stripLeadingEmoji(
    state.businessName || (isAr ? "بطاقة الولاء" : "Loyalty Pass"),
    emoji,
  );
  const colorPreset = resolveWalletWalletPreset(state.brandColor);
  const brandHex =
    state.brandColor && /^#[0-9a-fA-F]{6}$/.test(state.brandColor)
      ? state.brandColor
      : FREE_TIER_PRESETS[colorPreset];
  const bgRgb = parseHexToRgbTuple(brandHex);
  const isLightBg = getRelativeLuminance(bgRgb) > 0.45;
  const foregroundColor = isLightBg ? "rgb(17, 24, 39)" : "rgb(255, 255, 255)";
  const labelColor = isLightBg ? "rgb(75, 85, 99)" : "rgb(220, 220, 220)";

  const headerFields = stripChangeMessages(
    [
      isPoints
        ? {
            key: "points_header",
            label: isAr ? "النقاط" : "POINTS",
            value: String(state.points),
            changeMessage: isAr ? "رصيدك الآن %@ نقطة" : "You now have %@ points",
          }
        : isCoupon
          ? {
              key: "offer_header",
              label: isAr ? "العرض" : "OFFER",
              value: isAr ? "ترحيب" : "WELCOME",
              changeMessage: isAr ? "عرضك الآن %@" : "Your offer is %@",
            }
          : {
              key: "stamps_header",
              label: isAr ? "الأختام" : "STAMPS",
              value: `${stamps}/${target}`,
              changeMessage: isAr ? "لديك الآن %@ ختم" : "You now have %@ stamps",
            },
    ],
    isSilent,
  );

  const secondaryFields = isPoints
    ? [
        {
          key: "reward",
          label: isAr ? "المكافأة" : "REWARD",
          value: effectiveOffer,
          textAlignment: "PKTextAlignmentRight",
        },
      ]
    : isCoupon
      ? [
          {
            key: "details",
            label: isAr ? "التفاصيل" : "DETAILS",
            value: effectiveOffer,
            textAlignment: "PKTextAlignmentRight",
          },
        ]
      : [
          {
            key: "remaining",
            label: isAr ? "المتبقي" : "REMAINING",
            value: isAr ? `${remainingCount} متبقية` : `${remainingCount} left`,
          },
          {
            key: "reward",
            label: isAr ? "المكافأة" : "REWARD",
            value: effectiveOffer,
            textAlignment: "PKTextAlignmentRight",
          },
        ];

  const backFields = stripChangeMessages(
    [
      {
        key: "notifications",
        label: isAr ? "الإشعارات" : "NOTIFICATIONS",
        value: isSilent ? " " : (state.notification ?? " "),
        changeMessage: "%@",
      },
      {
        key: "serial",
        label: isAr ? "رقم البطاقة" : "PASS SERIAL",
        value: state.serial,
      },
    ],
    isSilent,
  );

  const isRawUuid = RAW_UUID_RE.test(state.serial.trim());
  const barcode = {
    message: state.serial,
    format: "PKBarcodeFormatQR",
    messageEncoding: "iso-8859-1",
    ...(isRawUuid ? {} : { altText: state.serial }),
  };

  const passJson: Record<string, unknown> = {
    formatVersion: 1,
    passTypeIdentifier: appleConfig.passTypeIdentifier,
    serialNumber: state.serial,
    teamIdentifier: appleConfig.teamIdentifier,
    organizationName: appleConfig.organizationName || rawName,
    description: isAr
      ? `بطاقة الولاء لـ ${rawName}`
      : `Loyalty card for ${rawName}`,
    logoText: rawName,
    backgroundColor: rgbTupleToCss(bgRgb),
    foregroundColor,
    labelColor,
    barcode,
    barcodes: [barcode],
    storeCard: {
      headerFields,
      primaryFields: [],
      secondaryFields,
      backFields,
    },
  };

  if (appleConfig.webServiceURL && appleConfig.authenticationToken) {
    passJson["webServiceURL"] = appleConfig.webServiceURL;
    passJson["authenticationToken"] = appleConfig.authenticationToken;
  }

  if (state.allowGeoAlerts !== false && state.locations && state.locations.length > 0) {
    passJson["locations"] = state.locations;
  }

  return passJson;
}

/**
 * Builds the pass payload.
 * When tierMode is not 'pro', enforces the WalletWallet Free payload (`buildWalletWalletFreePayload`).
 * When tierMode is 'pro' with a stripURL/stripDataUri, builds the retina storeCard pass.
 */
export function buildWalletPassPayload(state: WalletPassState): Record<string, unknown> {
  if (state.tierMode !== "pro") {
    return buildWalletWalletFreePayload(state);
  }

  const isAr = state.preferredLang === "ar";
  const isSilent = Boolean(state.silent);
  const isPoints = state.programType === "points";
  const isCoupon = state.programType === "coupon_morph" && !state.morphed;
  const effectiveOffer = resolveBilingualText(state.offer, state.offerAr, isAr ? "ar" : "en");
  const label = isPoints
    ? isAr
      ? "النقاط"
      : "POINTS"
    : isCoupon
      ? isAr
        ? "العرض"
        : "OFFER"
      : isAr
        ? "الأختام"
        : "STAMPS";
  const value = isPoints
    ? String(state.points)
    : isCoupon
      ? effectiveOffer
      : `${state.stamps}/${state.targetStamps}`;

  const changeMessage = isPoints
    ? isAr
      ? "لديك الآن %@ نقطة"
      : "You now have %@ points"
    : isCoupon
      ? isAr
        ? "عرضك الآن %@"
        : "Your offer is now %@"
      : isAr
        ? "لديك الآن %@ ختم"
        : "You now have %@ stamps";

  const headerFields = stripChangeMessages(
    [
      {
        label,
        value,
        changeMessage,
      },
    ],
    isSilent,
  );

  const secondaryFields = [
    ...(effectiveOffer
      ? [
          {
            label: isCoupon ? (isAr ? "التفاصيل" : "DETAILS") : isAr ? "المكافأة" : "REWARD",
            value: effectiveOffer,
          },
        ]
      : []),
  ];

  const backFields = stripChangeMessages(
    [
      {
        label: isAr ? "الإشعارات" : "NOTIFICATIONS",
        value: isSilent ? " " : (state.notification ?? " "),
        changeMessage: "%@",
      },
      {
        label: isAr ? "رقم البطاقة" : "PASS SERIAL",
        value: state.serial,
      },
    ],
    isSilent,
  );

  const emoji = iconToEmoji(state.stampIcon);
  const rawName = (state.businessName || (isAr ? "بطاقة الولاء" : "Loyalty Pass")).trim();
  const logoText = emoji && !rawName.startsWith(emoji) ? `${emoji} ${rawName}` : rawName;

  const isRawUuid = RAW_UUID_RE.test(state.serial.trim());

  const payload: Record<string, unknown> = {
    barcodeValue: state.serial,
    ...(isRawUuid ? {} : { barcodeAltText: state.serial }),
    barcodeFormat: "QR",
    logoText,
    description: isAr
      ? `بطاقة الولاء لـ ${state.businessName}`
      : `Loyalty card for ${state.businessName}`,
    headerFields,
    backFields,
    colorPreset: state.colorPreset || resolveColorPreset(state.brandColor, state.accentColor),
  };

  if (secondaryFields.length > 0) {
    payload["secondaryFields"] = secondaryFields;
  }

  if (!isSilent && state.notification) {
    payload["notification"] = state.notification;
  }

  const effectiveStrip = state.stripUrl || state.stripDataUri;
  if (effectiveStrip) {
    payload["stripURL"] = effectiveStrip;
  } else {
    payload["primaryFields"] = stripChangeMessages(
      [
        {
          label,
          value,
          changeMessage,
        },
      ],
      isSilent,
    );
  }

  if (state.brandColor && /^#[0-9a-fA-F]{6}$/.test(state.brandColor)) {
    payload["color"] = state.brandColor;
  }

  if (state.logoUrl) {
    payload["logoURL"] = state.logoUrl;
  }

  if (state.allowGeoAlerts !== false && state.locations && state.locations.length > 0) {
    payload["locations"] = state.locations;
  }

  return payload;
}
