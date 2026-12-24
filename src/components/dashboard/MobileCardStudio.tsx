import { useEffect, useState } from "react";
import {
  Check,
  Gift,
  ImagePlus,
  Loader2,
  Palette,
  ShieldCheck,
  Sparkles,
  Stamp,
  Trash2,
  Type,
  X,
  Zap,
} from "lucide-react";
import { PassPreview, type CardHotspot, type PassDesign } from "@/components/PassPreview";
import { TargetStampsPicker } from "@/components/TargetStampsPicker";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BILINGUAL_REWARD_PRESETS,
  EmojiIcon,
  FINAL_STAMP_ICON_ITEMS,
  STAMP_ICON_ITEMS,
} from "@/lib/emoji-assets";
import { CURATED_TEMPLATES, type CuratedTemplate } from "@/components/onboarding/LoyaltySetupStep";
import type { Locale } from "@/lib/i18n";
import {
  FREE_TIER_PRESETS,
  nearestFreeColorPreset,
  STRIP_STYLES,
  syncRewardTextWithTargetStamps,
  WALLET_COLOR_PRESETS,
  type FinalStampIconKey,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "@/lib/wallet-tier";

export interface MobileCardStudioProps {
  ar: boolean;
  uiLocale: Locale;
  design: PassDesign;
  stampIcon: string;
  finalStampIcon: FinalStampIconKey | null;
  colorPreset: WalletColorPreset;
  stripStyle: StripStyle;
  tierMode: WalletTierMode;
  isPro: boolean;
  activeTemplateId: string;
  isRuleEdit: boolean;
  hasUnsavedChanges: boolean;
  saving: boolean;
  onUpdateDesign: (patch: Partial<PassDesign>) => void;
  onStampIconChange: (emoji: string) => void;
  onFinalStampIconChange: (key: FinalStampIconKey | null) => void;
  onColorPresetChange: (preset: WalletColorPreset) => void;
  onStripStyleChange: (style: StripStyle) => void;
  onTierModeChange: (mode: WalletTierMode) => void;
  onApplyTemplate: (tpl: CuratedTemplate) => void;
  onLogoSelect: (file: File | undefined) => void;
  onLogoClear: () => void;
  onSaveAndPublish: () => void;
}

export function MobileCardStudio({
  ar,
  uiLocale,
  design,
  stampIcon,
  finalStampIcon,
  colorPreset,
  stripStyle,
  tierMode,
  isPro,
  activeTemplateId,
  isRuleEdit,
  hasUnsavedChanges,
  saving,
  onUpdateDesign,
  onStampIconChange,
  onFinalStampIconChange,
  onColorPresetChange,
  onStripStyleChange,
  onTierModeChange,
  onApplyTemplate,
  onLogoSelect,
  onLogoClear,
  onSaveAndPublish,
}: MobileCardStudioProps) {
  const [previewLocale, setPreviewLocale] = useState<Locale>(uiLocale);
  const [walletType, setWalletType] = useState<"apple" | "google">("apple");
  const [previewTier, setPreviewTier] = useState<WalletTierMode>(tierMode);
  const [activeSheet, setActiveSheet] = useState<CardHotspot | null>(null);

  useEffect(() => {
    setPreviewLocale(uiLocale);
  }, [uiLocale]);

  useEffect(() => {
    setPreviewTier(tierMode);
  }, [tierMode]);

  useEffect(() => {
    if (!activeSheet) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setActiveSheet(null);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeSheet]);

  const hotspotButtons: Array<{
    key: CardHotspot;
    label: string;
    icon: typeof Type;
  }> = [
    { key: "header", label: ar ? "الاسم والشعار" : "Header", icon: Type },
    { key: "stamps", label: ar ? "الأختام" : "Stamps", icon: Stamp },
    { key: "reward", label: ar ? "المكافأة" : "Reward", icon: Gift },
    { key: "theme", label: ar ? "اللون" : "Theme", icon: Palette },
  ];

  const sheetTitle =
    activeSheet === "header"
      ? ar
        ? "الشعار واسم النشاط"
        : "Logo & Shop Name"
      : activeSheet === "stamps"
        ? ar
          ? "الأختام وشكل الختم"
          : "Stamp Grid & Icons"
        : activeSheet === "reward"
          ? ar
            ? "المكافأة"
            : "Reward Row"
          : ar
            ? "لون البطاقة والمظهر"
            : "Card Color & Theme";

  return (
    <div className="md:hidden flex flex-col gap-3 pb-4" dir={ar ? "rtl" : "ltr"}>
      {/* Pinned Top Live Card Preview (~40% viewport) */}
      <div className="sticky top-[54px] z-20 -mx-4 px-4 pt-2 pb-2.5 bg-zinc-950/95 border-b border-zinc-800/80 shadow-lg">
        <PassPreview
          design={{
            ...design,
            stampIcon,
            finalStampIcon,
            stripStyle,
            tierMode: previewTier,
            colorPreset,
            progress: design.progress || 1,
          }}
          locale={previewLocale}
          walletType={walletType}
          onWalletTypeChange={setWalletType}
          showToggle
          showLocaleToggle
          onLocaleChange={setPreviewLocale}
          showTierToggle
          previewTier={previewTier}
          onPreviewTierChange={setPreviewTier}
          compact
          interactiveHotspots
          activeHotspot={activeSheet}
          onTapHotspot={(slot) => setActiveSheet(slot)}
        />
        <p className="mt-2 text-center text-[11px] font-medium text-zinc-400">
          {ar ? "اضغط على أي جزء في بطاقتك للتعديل" : "Tap any part of your card to edit"}
        </p>
      </div>

      {/* 4 Locked-Slot Quick Edit Controls */}
      <div className="grid grid-cols-2 gap-2">
        {hotspotButtons.map((item) => {
          const Icon = item.icon;
          const isActive = activeSheet === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setActiveSheet(item.key)}
              className={`flex min-h-[48px] items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-start text-xs font-semibold transition-all active:scale-[0.98] cursor-pointer ${
                isActive
                  ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                  : "border-zinc-800 bg-zinc-900/80 text-zinc-100 hover:border-zinc-700"
              }`}
            >
              <span className="grid size-8 place-items-center rounded-xl bg-zinc-800 text-emerald-400 shrink-0">
                <Icon className="size-4" />
              </span>
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Inline Save & Publish Bar */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-900/90 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1.5 text-zinc-300">
            <span
              className={`size-2 rounded-full ${
                hasUnsavedChanges ? "bg-amber-400" : "bg-emerald-400"
              }`}
            />
            {hasUnsavedChanges
              ? isRuleEdit
                ? ar
                  ? "تغييرات في قاعدة العرض غير محفوظة"
                  : "Unsaved offer rule changes"
                : ar
                  ? "لديك تعديلات غير محفوظة"
                  : "Unsaved draft changes"
              : ar
                ? "البطاقة متزامنة مع عملائك"
                : "Live card is up to date"}
          </span>
          <span className="text-zinc-500 font-medium">
            {tierMode === "pro" ? "Pro Studio" : ar ? "بسيط" : "Simple"}
          </span>
        </div>

        <Button
          type="button"
          onClick={onSaveAndPublish}
          disabled={saving}
          className={`h-12 w-full rounded-xl text-sm font-bold flex items-center justify-center gap-2 ${
            isRuleEdit
              ? "bg-amber-500 hover:bg-amber-400 text-zinc-950"
              : "bg-emerald-600 hover:bg-emerald-500 text-white"
          }`}
        >
          {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
          <span>{ar ? "حفظ ونشر" : "Save & Publish"}</span>
        </Button>
      </div>

      {/* Half-Height Non-Obscuring Bottom Sheet (leaves top ~40% live card fully visible) */}
      {activeSheet && (
        <>
          <div
            className="fixed inset-x-0 bottom-0 top-[44dvh] z-40 bg-black/35"
            onClick={() => setActiveSheet(null)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label={sheetTitle}
            dir={ar ? "rtl" : "ltr"}
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[55dvh] flex-col rounded-t-3xl border-t border-zinc-700 bg-zinc-950 text-zinc-100 shadow-[0_-20px_60px_rgba(0,0,0,0.75)] pb-[env(safe-area-inset-bottom)]"
          >
            {/* Drag Handle + Header */}
            <div className="shrink-0 px-4 pt-2.5 pb-2 border-b border-zinc-800/80">
              <div className="mx-auto mb-2 h-1.5 w-12 rounded-full bg-zinc-700" />
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">{sheetTitle}</h3>
                <button
                  type="button"
                  onClick={() => setActiveSheet(null)}
                  aria-label={ar ? "إغلاق" : "Close"}
                  className="grid size-9 place-items-center rounded-full bg-zinc-900 text-zinc-300 hover:text-white active:scale-95 cursor-pointer"
                >
                  <X className="size-4" />
                </button>
              </div>
            </div>

            {/* Scrollable Sheet Body */}
            <div className="flex-1 overflow-y-auto px-4 py-3.5 space-y-4">
              {activeSheet === "header" && (
                <>
                  {/* Logo Upload */}
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "شعار النشاط (اختياري)" : "Shop Logo (Optional)"}
                    </Label>
                    <div className="flex items-center gap-3">
                      {design.logoUrl ? (
                        <img
                          src={design.logoUrl}
                          alt=""
                          className="size-12 rounded-xl object-cover border border-zinc-700 bg-zinc-900 shrink-0"
                        />
                      ) : (
                        <div className="grid size-12 place-items-center rounded-xl border border-dashed border-zinc-700 bg-zinc-900 shrink-0">
                          <EmojiIcon icon={stampIcon} size={24} />
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3.5 text-xs font-semibold text-white cursor-pointer hover:bg-zinc-800">
                          <ImagePlus className="size-4 text-emerald-400" />
                          <span>{ar ? "رفع شعار" : "Upload Logo"}</span>
                          <input
                            type="file"
                            accept="image/*"
                            className="sr-only"
                            onChange={(e) => onLogoSelect(e.target.files?.[0])}
                          />
                        </label>
                        {design.logoUrl && (
                          <button
                            type="button"
                            onClick={onLogoClear}
                            className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-zinc-800 px-3 text-xs font-medium text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                          >
                            <Trash2 className="size-3.5" />
                            <span>{ar ? "إزالة" : "Remove"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Both EN & AR Business Name always shown together */}
                  <div className="space-y-1.5">
                    <Label htmlFor="mobile-name-en" className="text-xs font-semibold text-zinc-200">
                      Business Name (English)
                    </Label>
                    <Input
                      id="mobile-name-en"
                      dir="ltr"
                      value={design.businessNameEn}
                      onChange={(e) => onUpdateDesign({ businessNameEn: e.target.value })}
                      placeholder="e.g. Calm Corner Cafe"
                      className="h-11 bg-zinc-900 border-zinc-700 text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mobile-name-ar" className="text-xs font-semibold text-zinc-200">
                      اسم النشاط (بالعربي)
                    </Label>
                    <Input
                      id="mobile-name-ar"
                      dir="rtl"
                      value={design.businessName}
                      onChange={(e) => onUpdateDesign({ businessName: e.target.value })}
                      placeholder="مثال: مقهى الركن الهادئ"
                      className="h-11 bg-zinc-900 border-zinc-700 text-white text-right"
                    />
                  </div>
                </>
              )}

              {activeSheet === "stamps" && (
                <>
                  {/* Target Stamps 1-30 */}
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "عدد الأختام المطلوبة" : "Target Stamps"}
                    </Label>
                    <TargetStampsPicker
                      value={design.targetStamps}
                      ar={ar}
                      variant="dark"
                      onChange={(next) =>
                        onUpdateDesign({
                          targetStamps: next,
                          headlineEn: syncRewardTextWithTargetStamps(
                            design.headlineEn,
                            design.targetStamps,
                            next,
                          ),
                          headline: syncRewardTextWithTargetStamps(
                            design.headline,
                            design.targetStamps,
                            next,
                          ),
                        })
                      }
                    />
                  </div>

                  {/* Apple/WhatsApp-style Stamp Icon Picker */}
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "شكل الختم" : "Stamp Icon"}
                    </Label>
                    <div className="grid grid-cols-6 gap-2">
                      {STAMP_ICON_ITEMS.map((item) => {
                        const selected = stampIcon === item.emoji || stampIcon === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => onStampIconChange(item.emoji)}
                            aria-label={ar ? item.labelAr : item.labelEn}
                            className={`flex aspect-square min-h-[44px] items-center justify-center rounded-xl border transition-all active:scale-95 cursor-pointer ${
                              selected
                                ? "border-emerald-400 bg-emerald-500/15 ring-2 ring-emerald-400/50"
                                : "border-zinc-800 bg-zinc-900 hover:border-zinc-700"
                            }`}
                          >
                            <EmojiIcon icon={item.key} size={26} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Final Stamp Selector */}
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "الختم الأخير (المكافأة)" : "Final Stamp"}
                    </Label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onFinalStampIconChange(null)}
                        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-all cursor-pointer ${
                          finalStampIcon === null
                            ? "border-amber-400 bg-amber-500/15 text-amber-200 ring-1 ring-amber-400/50"
                            : "border-zinc-800 bg-zinc-900 text-zinc-300"
                        }`}
                      >
                        <span className="inline-flex items-center justify-center rounded-full p-0.5 ring-2 ring-amber-400/80">
                          <EmojiIcon icon={stampIcon} size={18} />
                        </span>
                        <span>{ar ? "نفس الختم" : "Same as stamp"}</span>
                      </button>

                      {FINAL_STAMP_ICON_ITEMS.map((item) => {
                        const selected = finalStampIcon === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => onFinalStampIconChange(item.key)}
                            title={ar ? item.labelAr : item.labelEn}
                            aria-label={ar ? item.labelAr : item.labelEn}
                            className={`flex size-11 items-center justify-center rounded-xl border transition-all active:scale-95 cursor-pointer ${
                              selected
                                ? "border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/50"
                                : "border-zinc-800 bg-zinc-900 hover:border-zinc-700"
                            }`}
                          >
                            <EmojiIcon icon={item.key} size={24} />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {activeSheet === "reward" && (
                <>
                  {/* Plain-English Safety Notice */}
                  <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-200">
                    <ShieldCheck className="size-4 shrink-0 text-emerald-400" />
                    <span>
                      {ar
                        ? "المكافآت المفتوحة حالياً لدى عملائك تبقى محفوظة"
                        : "Existing unlocked rewards stay safe"}
                    </span>
                  </div>

                  {/* 1-Tap Bilingual Reward Presets */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                      <Sparkles className="size-3.5 text-emerald-400" />
                      <span>{ar ? "اختيارات سريعة (تعبئة عربي + إنجليزي)" : "1-Tap Presets (EN + AR)"}</span>
                    </Label>
                    <div className="flex flex-wrap gap-1.5">
                      {BILINGUAL_REWARD_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() =>
                            onUpdateDesign({
                              headlineEn: preset.en,
                              headline: preset.ar,
                            })
                          }
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-xs font-medium text-zinc-100 hover:bg-zinc-800 active:scale-95 cursor-pointer"
                        >
                          <EmojiIcon icon={preset.iconKey} size={16} />
                          <span>{ar ? preset.ar : preset.en}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Both EN & AR Reward Inputs */}
                  <div className="space-y-1.5">
                    <Label htmlFor="mobile-reward-en" className="text-xs font-semibold text-zinc-200">
                      Reward Title (English)
                    </Label>
                    <Input
                      id="mobile-reward-en"
                      dir="ltr"
                      value={design.headlineEn}
                      onChange={(e) => onUpdateDesign({ headlineEn: e.target.value })}
                      placeholder="e.g. Free Drink"
                      className="h-11 bg-zinc-900 border-zinc-700 text-white"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="mobile-reward-ar" className="text-xs font-semibold text-zinc-200">
                      عنوان المكافأة (بالعربي)
                    </Label>
                    <Input
                      id="mobile-reward-ar"
                      dir="rtl"
                      value={design.headline}
                      onChange={(e) => onUpdateDesign({ headline: e.target.value })}
                      placeholder="مثال: مشروب مجاني"
                      className="h-11 bg-zinc-900 border-zinc-700 text-white text-right"
                    />
                  </div>
                </>
              )}

              {activeSheet === "theme" && (
                <>
                  {/* Simple vs Pro Studio Toggle */}
                  <div className="inline-flex w-full rounded-xl border border-zinc-800 bg-zinc-900 p-1">
                    <button
                      type="button"
                      onClick={() => onTierModeChange("free")}
                      className={`flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                        tierMode === "free"
                          ? "bg-zinc-800 text-emerald-300"
                          : "text-zinc-400"
                      }`}
                    >
                      <ShieldCheck className="size-3.5" />
                      <span>{ar ? "بسيط (مجاني)" : "Simple (Free)"}</span>
                    </button>
                    <button
                      type="button"
                      disabled={!isPro}
                      onClick={() => isPro && onTierModeChange("pro")}
                      className={`flex-1 min-h-[38px] inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-semibold ${
                        !isPro
                          ? "text-zinc-500 cursor-not-allowed"
                          : tierMode === "pro"
                            ? "bg-amber-500 text-zinc-950 cursor-pointer"
                            : "text-zinc-400 cursor-pointer"
                      }`}
                    >
                      <Zap className="size-3.5" />
                      <span>{ar ? "استوديو برو" : "Pro Studio"}</span>
                    </button>
                  </div>

                  {/* Curated Card Color Themes */}
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "لون البطاقة" : "Card Color"}
                    </Label>
                    <div className="grid grid-cols-3 gap-2">
                      {(Object.keys(WALLET_COLOR_PRESETS) as WalletColorPreset[]).map((key) => {
                        const preset = WALLET_COLOR_PRESETS[key];
                        const isSelected = colorPreset === key;
                        return (
                          <button
                            key={key}
                            type="button"
                            onClick={() => onColorPresetChange(key)}
                            className={`flex min-h-[44px] items-center gap-2 rounded-xl border px-2.5 text-xs font-semibold transition-all cursor-pointer ${
                              isSelected
                                ? "border-emerald-400 bg-zinc-800 text-white ring-1 ring-emerald-400/50"
                                : "border-zinc-800 bg-zinc-900 text-zinc-300"
                            }`}
                          >
                            <span
                              className="size-4 rounded-full border border-white/25 shrink-0"
                              style={{ backgroundColor: preset.hex }}
                            />
                            <span className="truncate">{ar ? preset.nameAr : preset.nameEn}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Pro Custom Color & Strip Styles (always editable & persisted) */}
                  <div className="space-y-3 pt-2 border-t border-zinc-800">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-zinc-200">
                        {ar ? "إعدادات اللون المخصص والشريط" : "Custom Color & Strip"}
                      </span>
                      <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
                        {ar ? "Pro / Apple Native" : "Pro / Apple Native"}
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <div className="flex-1 space-y-1">
                        <Label className="text-xs text-zinc-300">
                          {ar ? "لون مخصص للخلفية" : "Custom Card Color"}
                        </Label>
                        <div className="flex items-center gap-2">
                          <input
                            type="color"
                            value={design.background}
                            onChange={(e) => {
                              const nextHex = e.target.value;
                              onUpdateDesign({ background: nextHex });
                              onColorPresetChange(nearestFreeColorPreset(nextHex));
                            }}
                            className="size-10 rounded-lg border border-zinc-700 bg-zinc-900 p-0.5 cursor-pointer"
                          />
                          <span className="text-[11px] text-zinc-400">
                            {ar
                              ? `البديل المجاني: ${WALLET_COLOR_PRESETS[nearestFreeColorPreset(design.background)].nameAr}`
                              : `Free preset: ${WALLET_COLOR_PRESETS[nearestFreeColorPreset(design.background)].nameEn}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <Label className="text-xs text-zinc-300">
                        {ar ? "تصميم شريط الأختام" : "Stamp Strip Style"}
                      </Label>
                      <div className="grid grid-cols-3 gap-2">
                        {STRIP_STYLES.map((st) => (
                          <button
                            key={st.id}
                            type="button"
                            onClick={() => onStripStyleChange(st.id)}
                            className={`min-h-[42px] rounded-xl border p-2 text-[11px] font-semibold cursor-pointer ${
                              stripStyle === st.id
                                ? "border-amber-400 bg-amber-500/15 text-amber-200"
                                : "border-zinc-800 bg-zinc-900 text-zinc-300"
                            }`}
                          >
                            {ar ? st.nameAr.split(" ")[0] : st.nameEn.split(" ")[0]}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Quick Industry Templates Row */}
                  <div className="space-y-2 pt-2 border-t border-zinc-800">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "قوالب جاهزة حسب النشاط" : "Quick Industry Themes"}
                    </Label>
                    <div className="flex gap-2 overflow-x-auto pb-1">
                      {CURATED_TEMPLATES.map((tpl) => {
                        const isActive = activeTemplateId === tpl.id;
                        return (
                          <button
                            key={tpl.id}
                            type="button"
                            onClick={() => onApplyTemplate(tpl)}
                            className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold cursor-pointer ${
                              isActive
                                ? "border-emerald-400 bg-emerald-500/15 text-white"
                                : "border-zinc-800 bg-zinc-900 text-zinc-300"
                            }`}
                          >
                            <EmojiIcon icon={tpl.pillIcon} size={18} />
                            <span>{ar ? tpl.labelAr : tpl.labelEn}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Sticky Bottom Sheet Action Bar */}
            <div className="shrink-0 border-t border-zinc-800 bg-zinc-950 px-4 py-3 flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setActiveSheet(null)}
                className="h-11 rounded-xl border-zinc-700 bg-zinc-900 text-zinc-200 px-4"
              >
                {ar ? "تم" : "Done"}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  setActiveSheet(null);
                  onSaveAndPublish();
                }}
                disabled={saving}
                className={`h-11 flex-1 rounded-xl text-sm font-bold flex items-center justify-center gap-2 ${
                  isRuleEdit
                    ? "bg-amber-500 hover:bg-amber-400 text-zinc-950"
                    : "bg-emerald-600 hover:bg-emerald-500 text-white"
                }`}
              >
                {saving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
                <span>{ar ? "حفظ ونشر" : "Save & Publish"}</span>
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
