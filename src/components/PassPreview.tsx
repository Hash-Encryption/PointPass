import { useState, useMemo } from "react";
import { type PassTemplate, type ProgramType } from "@/constants/defaultTemplates";
import type { Locale } from "@/lib/i18n";
import { Apple, Palette, Pencil, QrCode, Smartphone } from "lucide-react";
import { generateStampStripSvgDataUri } from "@/lib/strip-svg";
import { EmojiIcon } from "@/lib/emoji-assets";
import { getCardPreviewState } from "@/lib/wallet-payload";
import {
  finalIconToEmoji,
  getStampGridLayout,
  iconToEmoji,
  nearestFreeColorPreset,
  type FinalStampIconKey,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "@/lib/wallet-tier";

export type CardHotspot = "header" | "stamps" | "reward" | "theme";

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
  stampIcon?: string | undefined;
  finalStampIcon?: FinalStampIconKey | null | undefined;
  stripStyle?: StripStyle | undefined;
  tierMode?: WalletTierMode | undefined;
  colorPreset?: WalletColorPreset | undefined;
  passCode?: string | undefined;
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
    finalStampIcon: null,
    stripStyle: "pizzatown",
    tierMode: "free",
    colorPreset: nearestFreeColorPreset(tpl.colors.background),
  };
}

function StampGrid({
  target,
  current,
  stampIcon,
  finalStampIcon,
  compact,
  onSelectStamps,
}: {
  target: number;
  current: number;
  stampIcon: string;
  finalStampIcon?: FinalStampIconKey | null | undefined;
  compact?: boolean | undefined;
  onSelectStamps?: ((stamps: number) => void) | undefined;
}) {
  const layout = getStampGridLayout(target);
  const { maxCols } = layout;

  // Build index rows from shared balanced row counts
  let cursor = 0;
  const rows = layout.rows.map((count) => {
    const indices = Array.from({ length: count }, (_, idx) => cursor + idx);
    cursor += count;
    return indices;
  });

  const finalEmoji = finalIconToEmoji(finalStampIcon);
  const iconSize =
    maxCols <= 5
      ? compact
        ? 22
        : 24
      : maxCols <= 7
        ? compact
          ? 18
          : 20
        : maxCols <= 8
          ? compact
            ? 16
            : 18
          : compact
            ? 14
            : 16;
  const padClass = maxCols <= 7 ? "p-1" : "p-0.5";
  const rowGapClass =
    maxCols <= 5
      ? compact
        ? "gap-2"
        : "gap-2.5"
      : maxCols <= 7
        ? "gap-1.5"
        : "gap-1";
  const stackGapClass =
    layout.rowCount >= 3 ? "space-y-1 py-0.5" : compact ? "space-y-1 py-0.5" : "space-y-1.5 py-1";

  return (
    <div className={`${stackGapClass} select-none`}>
      {rows.map((row, rowIdx) => (
        <div key={rowIdx} className={`flex items-center justify-center ${rowGapClass}`}>
          {row.map((i) => {
            const isStamped = i < current;
            const isFinal = i === layout.total - 1;
            const displayIcon = isFinal ? (finalEmoji ?? stampIcon) : stampIcon;
            const ringClass = isFinal
              ? "ring-2 ring-amber-400/85 bg-amber-400/15"
              : isStamped
                ? "bg-white/15"
                : "bg-black/20";

            const slotContent = isStamped ? (
              <EmojiIcon icon={displayIcon} size={iconSize} />
            ) : isFinal ? (
              <EmojiIcon
                icon={displayIcon}
                size={Math.max(12, iconSize - 2)}
                className={finalEmoji ? "opacity-90" : "opacity-55"}
              />
            ) : (
              <span
                className="block rounded-full bg-white/30"
                style={{ width: Math.max(10, iconSize - 4), height: Math.max(10, iconSize - 4) }}
              />
            );

            if (!onSelectStamps) {
              return (
                <span
                  key={i}
                  title={`Stamp ${i + 1}`}
                  className={`inline-flex shrink-0 items-center justify-center rounded-full ${padClass} transition-all ${ringClass}`}
                >
                  {slotContent}
                </span>
              );
            }

            return (
              <button
                type="button"
                key={i}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectStamps(i + 1);
                }}
                title={`Stamp ${i + 1}`}
                className={`inline-flex shrink-0 items-center justify-center rounded-full ${padClass} transition-transform cursor-pointer hover:scale-115 active:scale-95 ${ringClass}`}
              >
                {slotContent}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function HotspotBadge({ label, active }: { label: string; active?: boolean | undefined }) {
  return (
    <span
      className={`pointer-events-none absolute -top-2 end-1.5 z-10 inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-[9px] font-bold leading-none shadow-sm transition-colors ${
        active
          ? "bg-emerald-400 text-zinc-950"
          : "bg-zinc-950/85 text-white ring-1 ring-white/25"
      }`}
    >
      <Pencil className="size-2.5" />
      <span>{label}</span>
    </span>
  );
}

function PassBody({
  design,
  locale,
  walletType,
  effectiveTier,
  compact,
  interactiveHotspots,
  activeHotspot,
  onTapHotspot,
  onSelectStamps,
}: {
  design: PassDesign;
  locale: Locale;
  walletType: "apple" | "google";
  effectiveTier: WalletTierMode;
  compact?: boolean | undefined;
  interactiveHotspots?: boolean | undefined;
  activeHotspot?: CardHotspot | null | undefined;
  onTapHotspot?: ((slot: CardHotspot) => void) | undefined;
  onSelectStamps?: ((stamps: number) => void) | undefined;
}) {
  const ar = locale === "ar";
  const businessName = ar
    ? design.businessName || design.businessNameEn || "متجرك"
    : design.businessNameEn || design.businessName || "Your Store";
  const emoji = iconToEmoji(design.stampIcon || "⭐");
  const headline = ar
    ? design.headline || "مكافأة بعد اكتمال الأختام"
    : design.headlineEn || "Reward upon completion";

  const target = Math.max(1, design.targetStamps || 8);
  const current = Math.max(0, Math.min(design.progress || 0, target));
  const altCode = design.passCode || "PP-48219";

  const previewState = useMemo(
    () =>
      getCardPreviewState(
        {
          businessName,
          programType: design.program,
          stamps: current,
          targetStamps: target,
          rewardText: headline,
          brandHex: design.background,
          accentHex: design.accent,
          colorPreset: design.colorPreset,
          logoUrl: design.logoUrl,
          stampIcon: design.stampIcon,
          finalStampIcon: design.finalStampIcon,
          locale,
        },
        effectiveTier,
      ),
    [
      businessName,
      design.program,
      current,
      target,
      headline,
      design.background,
      design.accent,
      design.colorPreset,
      design.logoUrl,
      design.stampIcon,
      design.finalStampIcon,
      locale,
      effectiveTier,
    ],
  );

  const isFree = previewState.tier === "free";
  const fg = previewState.foregroundHex;

  // Generate Pro Retina Strip Data URI only in Pro Mode
  const stripDataUri = useMemo(() => {
    if (isFree) return null;
    try {
      return generateStampStripSvgDataUri({
        targetStamps: target,
        stamps: current,
        brandColor: previewState.backgroundHex,
        accentColor: previewState.accentHex,
        stampIcon: design.stampIcon,
        finalStampIcon: design.finalStampIcon,
        stripStyle: design.stripStyle || "pizzatown",
      });
    } catch {
      return null;
    }
  }, [
    isFree,
    target,
    current,
    previewState.backgroundHex,
    previewState.accentHex,
    design.stampIcon,
    design.finalStampIcon,
    design.stripStyle,
  ]);

  const isGoogle = walletType === "google";

  function hotspotClass(slot: CardHotspot) {
    if (!interactiveHotspots) return "";
    const isActive = activeHotspot === slot;
    return `relative w-full text-start rounded-xl p-1.5 -mx-1.5 transition-all cursor-pointer border ${
      isActive
        ? "border-emerald-400 bg-white/10 ring-2 ring-emerald-400/70"
        : "border-dashed border-white/40 hover:border-white/75 hover:bg-white/5"
    }`;
  }

  const headerContent = (
    <div className="flex w-full items-center justify-between gap-2.5">
      <div className="flex items-center gap-2 min-w-0 flex-1">
        {!isFree &&
          (previewState.showLogoImage && design.logoUrl ? (
            <img
              src={design.logoUrl}
              alt=""
              className={`${compact ? "size-7" : "size-8"} object-cover shrink-0 bg-white/15 ${
                isGoogle ? "rounded-full p-0.5" : "rounded-full"
              }`}
            />
          ) : (
            <span
              className={`grid ${compact ? "size-7" : "size-8"} place-items-center shrink-0 rounded-full`}
              style={{ backgroundColor: `${fg}1f` }}
            >
              <EmojiIcon icon={emoji} size={compact ? 18 : 20} />
            </span>
          ))}
        <p
          className={`truncate font-semibold tracking-tight leading-tight ${
            compact ? "text-[14px]" : "text-[15px]"
          }`}
          title={previewState.logoText}
        >
          {previewState.logoText}
        </p>
      </div>

      {/* Stacked native Apple/Google Wallet header field */}
      <div className="shrink-0 text-end">
        <p className="text-[9px] font-semibold uppercase tracking-wider opacity-80 leading-none">
          {previewState.headerLabel}
        </p>
        <p
          className={`mt-0.5 font-light tracking-tight tabular-nums leading-none ${
            compact ? "text-lg" : "text-2xl"
          }`}
        >
          {design.program === "points" ? current * 25 : previewState.headerValue}
        </p>
      </div>
    </div>
  );

  const stampsContent =
    design.program === "stamp" || design.program === "coupon_morph" ? (
      <div>
        {previewState.stampMode === "strip" ? (
          stripDataUri ? (
            <div className="relative overflow-hidden rounded-xl shadow-sm group">
              <img
                src={stripDataUri}
                alt="Wallet Pass Strip"
                className="w-full h-auto aspect-[3/1] object-cover block"
              />
              {onSelectStamps && !interactiveHotspots && (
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
            <div className="space-y-0.5">
              <p className="text-[9px] font-semibold uppercase tracking-wider opacity-80">
                {ar ? "تقدم الأختام" : "STAMP PROGRESS"}
              </p>
              <StampGrid
                target={target}
                current={current}
                stampIcon={emoji}
                finalStampIcon={design.finalStampIcon}
                compact={compact}
                onSelectStamps={interactiveHotspots ? undefined : onSelectStamps}
              />
            </div>
          )
        ) : (
          <div className="space-y-1">
            <p className="text-[9px] font-semibold uppercase tracking-wider opacity-80">
              {ar ? "تقدم الأختام" : "STAMP PROGRESS"}
            </p>
            <p
              dir="ltr"
              className={`whitespace-pre-line font-medium leading-snug ${
                target >= 17
                  ? compact
                    ? "text-[17px] tracking-wide"
                    : "text-[22px] tracking-wide"
                  : target >= 9
                    ? compact
                      ? "text-[15px] tracking-normal"
                      : "text-[18px] tracking-normal"
                    : compact
                      ? "text-[16px] tracking-normal"
                      : "text-[19px] tracking-normal"
              }`}
            >
              {previewState.freeStampProgress}
            </p>
          </div>
        )}
      </div>
    ) : (
      <div className="space-y-1">
        <p className="text-[10px] uppercase tracking-wider opacity-80 font-semibold">
          {ar ? "رصيد النقاط" : "POINTS BALANCE"}
        </p>
        <p className="text-3xl font-light tabular-nums leading-none">
          {current * 25} <span className="text-sm font-medium opacity-80">PTS</span>
        </p>
      </div>
    );

  const rewardContent = (
    <div
      className={
        previewState.rewardAlignment === "start"
          ? "grid w-full grid-cols-[auto_1fr] items-start gap-5"
          : "grid w-full grid-cols-[auto_1fr] items-start gap-3"
      }
    >
      <div className="text-start">
        <p className="text-[9px] uppercase tracking-wider opacity-75 font-semibold">
          {previewState.remainingLabel}
        </p>
        <p className={`mt-0.5 font-normal leading-snug ${compact ? "text-[13px]" : "text-[15px]"}`}>
          {previewState.remainingValue}
        </p>
      </div>

      <div className={`${previewState.rewardAlignment === "start" ? "text-start" : "text-end"} min-w-0`}>
        <p className="text-[9px] uppercase tracking-wider opacity-75 font-semibold">
          {previewState.rewardLabel}
        </p>
        <p
          dir="auto"
          className={`mt-0.5 font-normal leading-snug line-clamp-2 ${
            compact ? "text-[13px]" : "text-[15px]"
          }`}
          title={previewState.rewardValue}
        >
          {previewState.rewardValue}
        </p>
      </div>
    </div>
  );

  return (
    <div
      className={`flex flex-col justify-between ${compact ? "gap-2.5" : "gap-5"}`}
      style={{ color: fg }}
    >
      {/* Header Row */}
      {interactiveHotspots ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTapHotspot?.("header");
          }}
          className={hotspotClass("header")}
          aria-label={ar ? "تعديل الشعار واسم النشاط" : "Edit logo and business name"}
        >
          <HotspotBadge
            label={ar ? "الاسم" : "Name"}
            active={activeHotspot === "header"}
          />
          {headerContent}
        </button>
      ) : (
        headerContent
      )}

      {/* Stamp Grid Area */}
      {interactiveHotspots ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTapHotspot?.("stamps");
          }}
          className={hotspotClass("stamps")}
          aria-label={ar ? "تعديل الأختام" : "Edit stamps"}
        >
          <HotspotBadge
            label={ar ? "الأختام" : "Stamps"}
            active={activeHotspot === "stamps"}
          />
          {stampsContent}
        </button>
      ) : (
        stampsContent
      )}

      {/* Reward Row */}
      {interactiveHotspots ? (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onTapHotspot?.("reward");
          }}
          className={hotspotClass("reward")}
          aria-label={ar ? "تعديل المكافأة" : "Edit reward"}
        >
          <HotspotBadge
            label={ar ? "المكافأة" : "Reward"}
            active={activeHotspot === "reward"}
          />
          {rewardContent}
        </button>
      ) : (
        rewardContent
      )}

      {/* Centered Square QR Block */}
      <div className={`${compact ? "pt-0.5" : "pt-2"} flex justify-center`}>
        <div
          className={`bg-white flex flex-col items-center justify-center text-center shadow-sm ${
            compact
              ? isGoogle
                ? "rounded-xl p-2 w-[92px]"
                : "rounded-lg p-2 w-[88px]"
              : isGoogle
                ? "rounded-2xl p-3.5 w-[156px]"
                : "rounded-lg p-3 w-[148px]"
          }`}
        >
          <QrCode
            className={`${compact ? "size-12" : "size-24"} text-zinc-950 stroke-[1.75]`}
          />
          <p
            className={`mt-1 font-mono font-semibold text-zinc-900 tracking-wider leading-none ${
              compact ? "text-[9px]" : "text-[11px]"
            }`}
          >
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
  walletType: controlledWalletType,
  onWalletTypeChange,
  showLocaleToggle = false,
  onLocaleChange,
  showTierToggle = false,
  previewTier: controlledPreviewTier,
  onPreviewTierChange,
  compact = false,
  interactiveHotspots = false,
  activeHotspot = null,
  onTapHotspot,
}: {
  design: PassDesign;
  locale: Locale;
  onSelectStamps?: ((stamps: number) => void) | undefined;
  showToggle?: boolean | undefined;
  walletType?: "apple" | "google" | undefined;
  onWalletTypeChange?: ((next: "apple" | "google") => void) | undefined;
  showLocaleToggle?: boolean | undefined;
  onLocaleChange?: ((next: Locale) => void) | undefined;
  showTierToggle?: boolean | undefined;
  previewTier?: WalletTierMode | undefined;
  onPreviewTierChange?: ((next: WalletTierMode) => void) | undefined;
  compact?: boolean | undefined;
  interactiveHotspots?: boolean | undefined;
  activeHotspot?: CardHotspot | null | undefined;
  onTapHotspot?: ((slot: CardHotspot) => void) | undefined;
}) {
  const [internalWalletType, setInternalWalletType] = useState<"apple" | "google">("apple");
  const [internalPreviewTier, setInternalPreviewTier] = useState<WalletTierMode>(
    design.tierMode ?? "free",
  );
  const walletType = controlledWalletType ?? internalWalletType;
  const effectiveTier: WalletTierMode = controlledPreviewTier ?? (showTierToggle ? internalPreviewTier : (design.tierMode ?? "free"));

  function setWalletType(next: "apple" | "google") {
    if (onWalletTypeChange) onWalletTypeChange(next);
    else setInternalWalletType(next);
  }

  function setPreviewTier(next: WalletTierMode) {
    if (onPreviewTierChange) onPreviewTierChange(next);
    else setInternalPreviewTier(next);
  }

  const ar = locale === "ar";
  const previewMeta = useMemo(
    () =>
      getCardPreviewState(
        {
          businessName: ar
            ? design.businessName || design.businessNameEn || "متجرك"
            : design.businessNameEn || design.businessName || "Your Store",
          programType: design.program,
          stamps: design.progress || 0,
          targetStamps: design.targetStamps || 8,
          rewardText: ar ? design.headline : design.headlineEn,
          brandHex: design.background,
          accentHex: design.accent,
          colorPreset: design.colorPreset,
          logoUrl: design.logoUrl,
          stampIcon: design.stampIcon,
          finalStampIcon: design.finalStampIcon,
          locale,
        },
        effectiveTier,
      ),
    [ar, design, locale, effectiveTier],
  );
  const effectiveBg = previewMeta.backgroundHex;
  const cardRadius = walletType === "apple" ? "rounded-[14px]" : "rounded-[24px]";
  const cardPadding = compact ? "p-3" : walletType === "apple" ? "p-4" : "p-4.5";

  return (
    <div className={`w-full mx-auto ${compact ? "space-y-2" : "space-y-3"}`}>
      {(showToggle || showLocaleToggle || showTierToggle) && (
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {showTierToggle && (
            <div
              role="group"
              aria-label={ar ? "وضع معاينة الباقة" : "Preview tier mode"}
              className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-0.5 text-[11px] font-semibold"
            >
              <button
                type="button"
                aria-pressed={effectiveTier === "free"}
                onClick={() => setPreviewTier("free")}
                className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                  effectiveTier === "free"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {ar ? "مجاني" : "Free"}
              </button>
              <button
                type="button"
                aria-pressed={effectiveTier === "pro"}
                onClick={() => setPreviewTier("pro")}
                className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                  effectiveTier === "pro"
                    ? "bg-amber-500/20 text-amber-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                {ar ? "برو" : "Pro"}
              </button>
            </div>
          )}

          {showToggle && (
            <div className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-0.5 text-[11px] font-medium">
              <button
                type="button"
                onClick={() => setWalletType("apple")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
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
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                  walletType === "google"
                    ? "bg-zinc-800 text-white shadow-xs"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Smartphone className="size-3" />
                <span>Google Wallet</span>
              </button>
            </div>
          )}

          {showLocaleToggle && onLocaleChange && (
            <div className="inline-flex rounded-xl bg-zinc-900 border border-zinc-800 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => onLocaleChange("en")}
                className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                  locale === "en"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => onLocaleChange("ar")}
                className={`px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                  locale === "ar"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                عربي
              </button>
            </div>
          )}
        </div>
      )}

      {/* Authentic Native Card Geometry */}
      <figure className="relative transition-all">
        <div
          onClick={interactiveHotspots ? () => onTapHotspot?.("theme") : undefined}
          role={interactiveHotspots ? "button" : undefined}
          tabIndex={interactiveHotspots ? 0 : undefined}
          onKeyDown={
            interactiveHotspots
              ? (e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onTapHotspot?.("theme");
                  }
                }
              : undefined
          }
          aria-label={
            interactiveHotspots
              ? ar
                ? "تغيير لون البطاقة والتصميم"
                : "Change card color and theme"
              : undefined
          }
          className={`relative w-full max-w-[320px] mx-auto ${cardRadius} ${cardPadding} transition-colors duration-200 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.65)] ${
            interactiveHotspots
              ? activeHotspot === "theme"
                ? "ring-2 ring-emerald-400 cursor-pointer"
                : "ring-1 ring-dashed ring-white/35 cursor-pointer"
              : "ring-1 ring-white/10"
          }`}
          style={{ backgroundColor: effectiveBg }}
          dir={locale === "ar" ? "rtl" : "ltr"}
        >
          {interactiveHotspots && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTapHotspot?.("theme");
              }}
              className={`absolute -bottom-2.5 start-3 z-10 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9px] font-bold shadow-sm transition-colors cursor-pointer ${
                activeHotspot === "theme"
                  ? "bg-emerald-400 text-zinc-950"
                  : "bg-zinc-950/90 text-white ring-1 ring-white/25"
              }`}
            >
              <Palette className="size-2.5" />
              <span>{ar ? "اللون" : "Theme"}</span>
            </button>
          )}
          <PassBody
            design={design}
            locale={locale}
            walletType={walletType}
            effectiveTier={effectiveTier}
            compact={compact}
            interactiveHotspots={interactiveHotspots}
            activeHotspot={activeHotspot}
            onTapHotspot={onTapHotspot}
            onSelectStamps={onSelectStamps}
          />
        </div>
      </figure>
    </div>
  );
}
