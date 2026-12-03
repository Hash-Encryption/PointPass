import { useState, useMemo } from "react";
import { autoContrast, type PassTemplate, type ProgramType } from "@/constants/defaultTemplates";
import type { Locale } from "@/lib/i18n";
import { Apple, QrCode, Smartphone } from "lucide-react";
import { generateStampStripSvgDataUri } from "@/lib/strip-svg";
import {
  FREE_TIER_PRESETS,
  iconToEmoji,
  nearestFreeColorPreset,
  WALLET_COLOR_PRESETS,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "@/lib/wallet-tier";

export interface PassDesign {
  businessName: string;
  businessNameEn: string;
  logoUrl: string | null;
  background: string;
  accent: string;
  headline: string;
  headlineEn: string;
  subline: string;
  sublineEn: string;
  program: ProgramType;
  targetStamps: number;
  sarPerPoint: number;
  pointsPerReward: number;
  progress: number;
  stampIcon?: string;
  stripStyle?: StripStyle;
  tierMode?: WalletTierMode;
  colorPreset?: WalletColorPreset;
  passCode?: string;
}

export function designFromTemplate(tpl: PassTemplate, program: ProgramType): PassDesign {
  return {
    businessName: tpl.name.ar,
    businessNameEn: tpl.name.en,
    logoUrl: tpl.logoUrl,
    background: tpl.colors.background,
    accent: tpl.colors.accent,
    headline: tpl.program.reward.ar,
    headlineEn: tpl.program.reward.en,
    subline: tpl.fields[0]?.value.ar ?? "",
    sublineEn: tpl.fields[0]?.value.en ?? "",
    program,
    targetStamps: tpl.program.targetStamps ?? 8,
    sarPerPoint: tpl.program.sarPerPoint ?? 10,
    pointsPerReward: tpl.program.pointsPerReward ?? 100,
    progress: 1,
    stampIcon: "⭐",
    stripStyle: "pizzatown",
    tierMode: "free",
    colorPreset: nearestFreeColorPreset(tpl.colors.background),
  };
}

function StampGrid({
  target,
  current,
  emoji,
  onSelectStamps,
}: {
  target: number;
  current: number;
  emoji: string;
  onSelectStamps?: ((stamps: number) => void) | undefined;
}) {
  // 1 row for 5-8 stamps; balanced 2 rows (e.g. 5+4 for 9, 5+5 for 10) so no lone gift dangles
  const firstRowCount = target <= 8 ? target : Math.ceil(target / 2);
  const rows =
    target <= 8
      ? [Array.from({ length: target }, (_, i) => i)]
      : [
          Array.from({ length: firstRowCount }, (_, i) => i),
          Array.from({ length: target - firstRowCount }, (_, i) => i + firstRowCount),
        ];

  return (
    <div className="space-y-1.5 py-1 select-none">
      {rows.map((row, rowIdx) => (
        <div key={rowIdx} className="flex items-center justify-start gap-2.5">
          {row.map((i) => {
            const isStamped = i < current;
            const isFinal = i === target - 1;
            const icon = isStamped ? emoji : isFinal ? "🎁" : "⚪";
            return (
              <button
                type="button"
                key={i}
                onClick={() => onSelectStamps?.(i + 1)}
                title={`Stamp ${i + 1}`}
                className={`text-xl leading-none transition-transform ${
                  onSelectStamps
                    ? "cursor-pointer hover:scale-125 active:scale-95"
                    : "cursor-default"
                }`}
              >
                {icon}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PassBody({
  design,
  locale,
  walletType,
  onSelectStamps,
}: {
  design: PassDesign;
  locale: Locale;
  walletType: "apple" | "google";
  onSelectStamps?: ((stamps: number) => void) | undefined;
}) {
  const isFree = design.tierMode === "free";
  const presetHex =
    isFree && design.colorPreset && FREE_TIER_PRESETS[design.colorPreset]
      ? FREE_TIER_PRESETS[design.colorPreset]
      : design.background;

  const fg = autoContrast(presetHex);
  const businessName =
    locale === "ar"
      ? design.businessName || design.businessNameEn || "متجرك"
      : design.businessNameEn || design.businessName || "Your Store";
  const emoji = iconToEmoji(design.stampIcon || "⭐");
  const headline =
    locale === "ar"
      ? design.headline || "مكافأة بعد اكتمال الأختام"
      : design.headlineEn || "Reward upon completion";

  const target = Math.max(1, design.targetStamps || 8);
  const current = Math.max(0, Math.min(design.progress || 0, target));
  const remaining = Math.max(0, target - current);
  const altCode = design.passCode || "PP-48219";

  // Generate Pro Retina Strip Data URI if in Pro Mode
  const stripDataUri = useMemo(() => {
    if (isFree) return null;
    try {
      return generateStampStripSvgDataUri({
        targetStamps: target,
        stamps: current,
        brandColor: design.background,
        accentColor: design.accent,
        stampIcon: design.stampIcon,
        stripStyle: design.stripStyle || "pizzatown",
      });
    } catch {
      return null;
    }
  }, [
    isFree,
    target,
    current,
    design.background,
    design.accent,
    design.stampIcon,
    design.stripStyle,
  ]);

  const isGoogle = walletType === "google";

  return (
    <div className="flex flex-col justify-between gap-5" style={{ color: fg }}>
      {/* Header Row: Single clean logo/icon + business name on left, stacked native counter on right */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {design.logoUrl ? (
            <img
              src={design.logoUrl}
              alt=""
              className={`size-8 object-contain shrink-0 ${
                isGoogle ? "rounded-full bg-white/15 p-0.5" : "rounded-lg"
              }`}
            />
          ) : (
            <span
              className={`grid size-8 place-items-center text-base shrink-0 ${
                isGoogle ? "rounded-full" : "rounded-lg"
              }`}
              style={{ backgroundColor: `${fg}1f` }}
            >
              {emoji}
            </span>
          )}
          <p className="truncate text-[15px] font-semibold tracking-tight leading-tight" title={businessName}>
            {businessName}
          </p>
        </div>

        {/* Stacked native Apple/Google Wallet header field */}
        <div className="shrink-0 text-end">
          <p className="text-[10px] font-semibold uppercase tracking-wider opacity-80 leading-none">
            {design.program === "points"
              ? locale === "ar"
                ? "النقاط"
                : "POINTS"
              : locale === "ar"
                ? "الأختام"
                : "STAMPS"}
          </p>
          <p className="mt-1 text-2xl font-light tracking-tight tabular-nums leading-none">
            {design.program === "points" ? current * 25 : `${current}/${target}`}
          </p>
        </div>
      </div>

      {/* Center Stamp / Strip Area directly on card canvas */}
      {design.program === "stamp" || design.program === "coupon_morph" ? (
        <div>
          {!isFree && stripDataUri ? (
            <div className="relative overflow-hidden rounded-xl shadow-sm group">
              <img
                src={stripDataUri}
                alt="Wallet Pass Strip"
                className="w-full h-auto aspect-[3/1] object-cover block"
              />
              {onSelectStamps && (
                <div className="absolute inset-0 flex items-center justify-around opacity-0 group-hover:opacity-100 transition-opacity bg-black/50 backdrop-blur-xs">
                  {Array.from({ length: target }).map((_, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => onSelectStamps(i + 1)}
                      title={`Set to ${i + 1} stamps`}
                      className="size-7 rounded-full bg-white/20 hover:bg-white text-white hover:text-black font-bold text-[10px] flex items-center justify-center transition-all cursor-pointer"
                    >
                      {i + 1}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-1">
              <p className="text-[10px] font-semibold uppercase tracking-wider opacity-80">
                {locale === "ar" ? "تقدم الأختام" : "STAMP PROGRESS"}
              </p>
              <StampGrid
                target={target}
                current={current}
                emoji={emoji}
                onSelectStamps={onSelectStamps}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-1">
          <p className="text-[10px] uppercase tracking-wider opacity-80 font-semibold">
            {locale === "ar" ? "رصيد النقاط" : "POINTS BALANCE"}
          </p>
          <p className="text-3xl font-light tabular-nums leading-none">
            {current * 25} <span className="text-sm font-medium opacity-80">PTS</span>
          </p>
        </div>
      )}

      {/* Auxiliary 2-Column Row: REMAINING (start) + REWARD (end) */}
      <div className="grid grid-cols-[auto_1fr] items-start gap-4">
        <div className="text-start">
          <p className="text-[10px] uppercase tracking-wider opacity-75 font-semibold">
            {locale === "ar" ? "المتبقي" : "REMAINING"}
          </p>
          <p className="mt-0.5 text-[15px] font-normal leading-snug">
            {remaining} {locale === "ar" ? "أختام" : "left"}
          </p>
        </div>

        <div className="text-end min-w-0">
          <p className="text-[10px] uppercase tracking-wider opacity-75 font-semibold">
            {locale === "ar" ? "المكافأة" : "REWARD"}
          </p>
          <p
            dir="auto"
            className="mt-0.5 text-[15px] font-normal leading-snug line-clamp-2"
            title={headline}
          >
            {headline}
          </p>
        </div>
      </div>

      {/* Centered Square QR Block */}
      <div className="pt-2 flex justify-center">
        <div
          className={`bg-white flex flex-col items-center justify-center text-center shadow-sm ${
            isGoogle ? "rounded-2xl p-3.5 w-[156px]" : "rounded-lg p-3 w-[148px]"
          }`}
        >
          <QrCode className="size-24 text-zinc-950 stroke-[1.75]" />
          <p className="mt-1.5 text-[11px] font-mono font-semibold text-zinc-900 tracking-wider leading-none">
            {altCode}
          </p>
        </div>
      </div>
    </div>
  );
}

export function PassPreview({
  design,
  locale,
  onSelectStamps,
  showToggle = true,
}: {
  design: PassDesign;
  locale: Locale;
  onSelectStamps?: ((stamps: number) => void) | undefined;
  showToggle?: boolean;
}) {
  const [walletType, setWalletType] = useState<"apple" | "google">("apple");

  const isFree = design.tierMode === "free";
  const effectiveBg =
    isFree && design.colorPreset && WALLET_COLOR_PRESETS[design.colorPreset]
      ? WALLET_COLOR_PRESETS[design.colorPreset].hex
      : design.background;

  return (
    <div className="w-full mx-auto space-y-3">
      {showToggle && (
        <div className="flex items-center justify-center">
          <div className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-0.5 text-[11px] font-medium">
            <button
              type="button"
              onClick={() => setWalletType("apple")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg transition-colors ${
                walletType === "apple"
                  ? "bg-zinc-800 text-white shadow-xs"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Apple className="size-3" />
              <span>Apple Wallet</span>
            </button>
            <button
              type="button"
              onClick={() => setWalletType("google")}
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg transition-colors ${
                walletType === "google"
                  ? "bg-zinc-800 text-white shadow-xs"
                  : "text-zinc-400 hover:text-zinc-200"
              }`}
            >
              <Smartphone className="size-3" />
              <span>Google Wallet</span>
            </button>
          </div>
        </div>
      )}

      {/* Authentic Native Card Geometry */}
      {walletType === "apple" ? (
        <figure className="relative transition-all">
          <div
            className="w-full max-w-[320px] mx-auto rounded-[14px] p-4 transition-colors duration-200 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.65)] ring-1 ring-white/10"
            style={{ backgroundColor: effectiveBg }}
            dir={locale === "ar" ? "rtl" : "ltr"}
          >
            <PassBody
              design={design}
              locale={locale}
              walletType="apple"
              onSelectStamps={onSelectStamps}
            />
          </div>
        </figure>
      ) : (
        <figure className="relative transition-all">
          <div
            className="w-full max-w-[320px] mx-auto overflow-hidden rounded-[24px] p-4.5 transition-colors duration-200 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.65)] ring-1 ring-white/10"
            style={{ backgroundColor: effectiveBg }}
            dir={locale === "ar" ? "rtl" : "ltr"}
          >
            <PassBody
              design={design}
              locale={locale}
              walletType="google"
              onSelectStamps={onSelectStamps}
            />
          </div>
        </figure>
      )}
    </div>
  );
}
