import {
  clampTargetStamps,
  finalIconToEmoji,
  iconToEmoji,
  nearestFreeColorPreset,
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

function detectPresetFromHex(hex?: string | null): WalletColorPreset | null {
  if (!hex || !/^#[0-9a-fA-F]{6}$/.test(hex)) return null;

  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;

  // Very dark or achromatic colors map to dark
  if (l < 0.12 || d < 0.1) return null;

  let h = 0;
  if (max === r) {
    h = ((g - b) / d) % 6;
  } else if (max === g) {
    h = (b - r) / d + 2;
  } else {
    h = (r - g) / d + 4;
  }
  h = Math.round(h * 60);
  if (h < 0) h += 360;

  if (h >= 15 && h < 55) return "orange";
  if (h >= 55 && h < 170) return "green";
  if (h >= 170 && h < 255) return "blue";
  if (h >= 255 && h < 330) return "purple";
  return "red";
}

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
 * Builds a 100% Free-tier-compliant pass payload for Apple Wallet and Google Wallet.
 * Features a visual emoji stamp progress bar, header counter, and clean 2-column secondary fields.
 */
export function buildBaselineWalletPassPayload(state: WalletPassState): Record<string, unknown> {
  const isAr = state.preferredLang === "ar";
  const isSilent = Boolean(state.silent);
  const isPoints = state.programType === "points";
  const isCoupon = state.programType === "coupon_morph" && !state.morphed;
  const target = clampTargetStamps(state.targetStamps, 8);
  const stamps = Math.max(0, state.stamps || 0);
  const emoji = iconToEmoji(state.stampIcon);
  const remainingCount = Math.max(0, target - stamps);
  const hasUnlockedReward = stamps >= target || (state.unlockedRewardsCount ?? 0) > 0;
  const effectiveOffer = resolveBilingualText(
    state.offer,
    state.offerAr,
    isAr ? "ar" : "en",
    isAr ? "مكافأة مجانية" : "Special Reward",
  );

  const rawName = (state.businessName || (isAr ? "بطاقة الولاء" : "Loyalty Pass")).trim();
  const logoText = emoji && !rawName.startsWith(emoji) ? `${emoji} ${rawName}` : rawName;

  const colorPreset = state.colorPreset || resolveColorPreset(state.brandColor, state.accentColor);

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

    const finalEmoji = finalIconToEmoji(state.finalStampIcon);
    let progressValue: string;
    if (hasUnlockedReward) {
      const unlockedIcon = finalEmoji || emoji;
      progressValue = isAr
        ? `${unlockedIcon} المكافأة جاهزة للاستبدال!`
        : `${unlockedIcon} REWARD UNLOCKED!`;
    } else if (target > 12) {
      const filled = Math.round((Math.min(stamps, target) / target) * 10);
      const bar = "▰".repeat(filled) + "▱".repeat(10 - filled);
      progressValue = `${bar} ${stamps}/${target}`;
    } else {
      const earned = Array(Math.min(stamps, target)).fill(emoji);
      const unclaimedMiddleCount = Math.max(0, target - 1 - stamps);
      const middle = Array(unclaimedMiddleCount).fill("⚪");
      progressValue = [...earned, ...middle, finalEmoji ?? "⚪"].join(" ");
    }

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

  if (state.allowGeoAlerts !== false && state.locations && state.locations.length > 0) {
    payload["locations"] = state.locations;
  }

  return payload;
}

/**
 * Builds the pass payload.
 * When tierMode is 'free' or when no visual strip is available, uses the enhanced baseline Free layout.
 * When tierMode is 'pro' with a stripURL/stripDataUri, builds the retina storeCard pass.
 */
export function buildWalletPassPayload(state: WalletPassState): Record<string, unknown> {
  if (state.tierMode === "free") {
    return buildBaselineWalletPassPayload(state);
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
