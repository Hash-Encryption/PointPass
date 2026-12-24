import { useEffect, useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { arSA, enUS } from "date-fns/locale";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { LocalQrCode, downloadQrCanvas } from "@/components/LocalQrCode";
import { PassPreview, type PassDesign } from "@/components/PassPreview";
import {
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Gift,
  History,
  Loader2,
  QrCode,
  Sparkles,
  Smartphone,
  Stamp,
} from "lucide-react";
import {
  type FinalStampIconKey,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "@/lib/wallet-tier";

export interface OwnerOverviewProps {
  business: {
    id: string;
    slug: string;
    name_ar: string;
    name_en: string;
    brand_color?: string;
    accent_color?: string;
    logo_url?: string | null;
    offer_ar?: string | null;
    offer_en?: string | null;
    program_type: "stamp" | "points" | "coupon_morph";
    target_stamps: number | null;
    sar_per_point: number | null;
    points_per_reward: number;
    template_id?: string | null;
  };
  ar: boolean;
  onNavigateTab: (tab: string) => void;
  onOpenQrModal?: (() => void) | undefined;
  design?: PassDesign | undefined;
  tierMode?: WalletTierMode | undefined;
  colorPreset?: WalletColorPreset | undefined;
  stripStyle?: StripStyle | undefined;
  stampIcon?: string | undefined;
  finalStampIcon?: FinalStampIconKey | null | undefined;
}

type LifecycleSummary = {
  design_version: number;
  legacy_holders_count: number;
  legacy_breakdown: Array<{
    offer_version_id: string;
    version: number;
    target_stamps: number;
    reward_title_en: string;
    reward_title_ar: string | null;
    count: number;
  }>;
};

export function OwnerOverview({
  business,
  ar,
  onNavigateTab,
  onOpenQrModal,
  design,
  tierMode = "free",
  colorPreset = "green",
  stripStyle = "pizzatown",
  stampIcon = "⭐",
  finalStampIcon = null,
}: OwnerOverviewProps) {
  const [canvasInstance, setCanvasInstance] = useState<HTMLCanvasElement | null>(null);
  const [statsExpanded, setStatsExpanded] = useState(false);
  const [legacyExpanded, setLegacyExpanded] = useState(false);
  const [previewTier, setPreviewTier] = useState<WalletTierMode>(tierMode);

  useEffect(() => {
    setPreviewTier(tierMode);
  }, [tierMode]);

  const joinUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/join/${business.slug}`
      : `https://pointpass.pages.dev/join/${business.slug}`;

  const summaryQuery = useQuery({
    queryKey: ["owner-overview-summary", business.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc("operations_dashboard_summary", { _business_id: business.id })
        .single();
      if (error) throw error;
      return data as {
        total_customers: number;
        new_customers_30d: number;
        identified_customers: number;
        anonymous_customers: number;
      };
    },
  });

  const analyticsQuery = useQuery({
    queryKey: ["owner-overview-analytics", business.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc("business_analytics", { _business_id: business.id })
        .single();
      if (error) throw error;
      return data as {
        summary: {
          totalTransactions: number;
          earns: number;
          redemptions: number;
          redemptionRate: number;
          activeBranches: number;
          activeStaff: number;
        };
        recent: Array<{
          id: string;
          createdAt: string;
          action: string;
          branchNameAr: string;
          branchNameEn: string;
          staffNameAr: string;
          staffNameEn: string;
          amountSar: number | null;
          stampDelta: number | null;
          pointsDelta: number | null;
        }>;
      };
    },
  });

  const lifecycleQuery = useQuery({
    queryKey: ["owner-offer-lifecycle", business.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_offer_lifecycle_summary", {
        _business_id: business.id,
      });
      if (error) return null;
      return data as LifecycleSummary;
    },
  });

  const summary = summaryQuery.data;
  const analytics = analyticsQuery.data;
  const lifecycle = lifecycleQuery.data;

  function copyJoinLink() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(joinUrl);
      toast.success(ar ? "تم نسخ رابط الانضمام!" : "Join link copied!");
    }
  }

  function handleDownloadQr() {
    downloadQrCanvas(canvasInstance, `${business.slug}-counter-qr.png`);
    toast.success(ar ? "تم تحميل رمز QR لستاند الكاشير!" : "Counter QR code downloaded!");
  }

  function formatDate(iso: string) {
    try {
      return format(new Date(iso), "dd MMM, HH:mm", { locale: ar ? arSA : enUS });
    } catch {
      return iso;
    }
  }

  const livePassDesign: PassDesign = useMemo(() => {
    if (design) {
      return {
        ...design,
        headline: design.headline,
        headlineEn: design.headlineEn,
        background: design.background || business.brand_color || "#121214",
        accent: design.accent || business.accent_color || "#10B981",
        stampIcon,
        finalStampIcon,
        stripStyle,
        tierMode: previewTier,
        colorPreset,
        progress: design.progress || 1,
      };
    }
    return {
      businessName: business.name_ar,
      businessNameEn: business.name_en,
      logoUrl: business.logo_url ?? null,
      background: business.brand_color || "#121214",
      accent: business.accent_color || "#10B981",
      headline: business.offer_ar || "مكافأة مجانية",
      headlineEn: business.offer_en || "Special Reward",
      subline: ar ? "مكافأتك الجاية على بُعد زيارة" : "Thanks for your loyalty",
      sublineEn: "Thanks for your loyalty",
      program: business.program_type,
      targetStamps: business.target_stamps ?? 8,
      sarPerPoint: business.sar_per_point ?? 10,
      pointsPerReward: business.points_per_reward ?? 100,
      progress: 1,
      stampIcon,
      finalStampIcon,
      stripStyle,
      tierMode: previewTier,
      colorPreset,
    };
  }, [design, business, ar, previewTier, colorPreset, stripStyle, stampIcon, finalStampIcon]);

  const redemptionRatePercent = analytics?.summary.redemptionRate
    ? Math.round(analytics.summary.redemptionRate * 100)
    : 0;

  const legacyCount = lifecycle?.legacy_holders_count ?? 0;
  const primaryLegacy = lifecycle?.legacy_breakdown?.[0];

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* COMPACT UNIFIED STATS BLOCK (~110px mobile / ~76px desktop) */}
      <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-zinc-900/80 shadow-lg">
        {/* Desktop 4-column single horizontal bar */}
        <div className="hidden md:grid md:grid-cols-4 md:divide-x md:divide-zinc-800 rtl:md:divide-x-reverse">
          <button
            type="button"
            onClick={() => onNavigateTab("customers")}
            className="flex items-center justify-between px-4 py-3 text-start transition hover:bg-zinc-800/40"
          >
            <div>
              <div className="text-[11px] font-medium text-zinc-300">
                {ar ? "بطاقات المحفظة" : "Active Wallet Passes"}
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-xl font-black text-white">
                  {summaryQuery.isLoading ? (
                    <Loader2 className="inline size-4 animate-spin text-zinc-400" />
                  ) : (
                    (summary?.total_customers ?? 0).toLocaleString()
                  )}
                </span>
                <span className="text-[11px] font-medium text-emerald-400">
                  +{summary?.new_customers_30d ?? 0} {ar ? "هذا الشهر" : "this mo"}
                </span>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigateTab("customers")}
            className="flex items-center justify-between px-4 py-3 text-start transition hover:bg-zinc-800/40"
          >
            <div>
              <div className="text-[11px] font-medium text-zinc-300">
                {ar ? "الأختام الممنوحة" : "Stamps Issued"}
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-xl font-black text-white">
                  {analyticsQuery.isLoading ? (
                    <Loader2 className="inline size-4 animate-spin text-zinc-400" />
                  ) : (
                    (analytics?.summary.earns ?? 0).toLocaleString()
                  )}
                </span>
                <span className="text-[11px] text-zinc-300 font-mono">
                  {analytics?.summary.totalTransactions ?? 0} {ar ? "عملية" : "actions"}
                </span>
              </div>
            </div>
          </button>

          <button
            type="button"
            onClick={() => onNavigateTab("customers")}
            className="flex items-center justify-between px-4 py-3 text-start transition hover:bg-zinc-800/40"
          >
            <div>
              <div className="text-[11px] font-medium text-zinc-300">
                {ar ? "المكافآت المستبدلة" : "Rewards Redeemed"}
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <span className="text-xl font-black text-white">
                  {analyticsQuery.isLoading ? (
                    <Loader2 className="inline size-4 animate-spin text-zinc-400" />
                  ) : (
                    (analytics?.summary.redemptions ?? 0).toLocaleString()
                  )}
                </span>
                <span className="text-[11px] font-medium text-purple-300">
                  {redemptionRatePercent}% {ar ? "تحويل" : "rate"}
                </span>
              </div>
            </div>
          </button>

          <div className="flex items-center justify-between gap-2 px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-400">
                <span className="size-1.5 rounded-full bg-emerald-400" />
                <span>{ar ? "نشط" : "Live"}</span>
              </div>
              <div dir="ltr" className="truncate font-mono text-xs font-bold text-white mt-0.5">
                /{business.slug}
              </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <Button
                size="sm"
                variant="outline"
                onClick={copyJoinLink}
                className="h-8 px-2.5 text-[11px] border-zinc-700 bg-zinc-800/70 text-zinc-100 hover:bg-zinc-700"
              >
                <Copy className="size-3 me-1" />
                {ar ? "نسخ" : "Copy"}
              </Button>
              <Button
                size="sm"
                asChild
                className="h-8 px-2.5 text-[11px] bg-emerald-600 text-white hover:bg-emerald-500"
              >
                <a href={joinUrl} target="_blank" rel="noopener noreferrer">
                  {ar ? "فتح" : "Open"}
                  <ExternalLink className="size-3 ms-1" />
                </a>
              </Button>
            </div>
          </div>
        </div>

        {/* Mobile compact 2-row block (~110px) */}
        <div className="md:hidden">
          <button
            type="button"
            onClick={() => setStatsExpanded((prev) => !prev)}
            className="grid w-full grid-cols-3 divide-x divide-zinc-800 rtl:divide-x-reverse px-2 py-2.5 text-center"
          >
            <div className="px-1">
              <div className="text-[10px] font-medium text-zinc-300 truncate">
                {ar ? "البطاقات" : "Passes"}
              </div>
              <div className="text-lg font-black text-white leading-tight mt-0.5">
                {summaryQuery.isLoading ? "…" : (summary?.total_customers ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="px-1">
              <div className="text-[10px] font-medium text-zinc-300 truncate">
                {ar ? "الأختام" : "Stamps"}
              </div>
              <div className="text-lg font-black text-white leading-tight mt-0.5">
                {analyticsQuery.isLoading ? "…" : (analytics?.summary.earns ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="px-1">
              <div className="text-[10px] font-medium text-zinc-300 truncate">
                {ar ? "المكافآت" : "Redeemed"}
              </div>
              <div className="text-lg font-black text-white leading-tight mt-0.5">
                {analyticsQuery.isLoading
                  ? "…"
                  : (analytics?.summary.redemptions ?? 0).toLocaleString()}
              </div>
            </div>
          </button>

          {statsExpanded && (
            <div className="grid grid-cols-3 divide-x divide-zinc-800 rtl:divide-x-reverse border-t border-zinc-800/80 bg-zinc-950/50 px-2 py-2 text-center text-[10px] text-zinc-300">
              <div>
                +{summary?.new_customers_30d ?? 0} {ar ? "جديد/شهر" : "new/mo"}
              </div>
              <div className="font-mono">
                {analytics?.summary.totalTransactions ?? 0} {ar ? "عملية" : "actions"}
              </div>
              <div className="text-purple-300">
                {redemptionRatePercent}% {ar ? "تحويل" : "rate"}
              </div>
            </div>
          )}

          <div className="flex items-center justify-between gap-2 border-t border-zinc-800 bg-zinc-950/60 px-3 py-2">
            <div className="flex items-center gap-1.5 min-w-0 text-xs">
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
              <span className="font-semibold text-emerald-400 shrink-0">{ar ? "نشط" : "Live"}</span>
              <span className="text-zinc-500">·</span>
              <span dir="ltr" className="truncate font-mono text-zinc-200">
                /{business.slug}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={copyJoinLink}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800/80 px-2 text-[11px] font-semibold text-zinc-100"
              >
                <Copy className="size-3" />
                {ar ? "نسخ" : "Copy"}
              </button>
              <a
                href={joinUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex h-7 items-center gap-1 rounded-lg bg-emerald-600 px-2 text-[11px] font-semibold text-white"
              >
                {ar ? "فتح" : "Open"}
                <ExternalLink className="size-3" />
              </a>
            </div>
          </div>
        </div>
      </div>

      {/* MOBILE ONLY: Primary 1-tap actions (Cashier Scanner & Counter QR) */}
      <div className="grid grid-cols-2 gap-2.5 md:hidden">
        <a
          href="/scan"
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-3 text-xs font-bold text-white shadow-sm active:scale-[0.98]"
        >
          <Smartphone className="size-4 shrink-0" />
          <span className="truncate">{ar ? "شاشة الكاشير" : "Cashier Scanner"}</span>
        </a>
        <button
          type="button"
          onClick={() => onOpenQrModal?.()}
          className="flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-900 px-3 text-xs font-bold text-zinc-100 active:scale-[0.98] cursor-pointer"
        >
          <QrCode className="size-4 shrink-0 text-emerald-400" />
          <span className="truncate">{ar ? "باركود الطاولة" : "Counter QR"}</span>
        </button>
      </div>

      {/* COLLAPSIBLE LEGACY-HOLDERS STATUS LINE (auto-hidden when 0) */}
      {legacyCount > 0 && primaryLegacy && (
        <div className="rounded-xl border border-amber-500/25 bg-amber-500/5 px-3.5 py-2.5 text-xs text-zinc-200">
          <button
            type="button"
            onClick={() => setLegacyExpanded((prev) => !prev)}
            className="flex w-full items-center justify-between gap-2 text-start"
          >
            <div className="flex items-center gap-2 min-w-0">
              <History className="size-4 shrink-0 text-amber-400" />
              <span className="truncate">
                {ar ? (
                  <>
                    العرض السابق ({primaryLegacy.target_stamps} أختام ←{" "}
                    {primaryLegacy.reward_title_ar || primaryLegacy.reward_title_en}):{" "}
                    <strong className="text-amber-300">{legacyCount}</strong> عميل لا يزالون يكملون
                    دورتهم، وسيتم ترقيتهم تلقائياً بعد الاستبدال.
                  </>
                ) : (
                  <>
                    Previous offer ({primaryLegacy.target_stamps} stamps &rarr;{" "}
                    {primaryLegacy.reward_title_en}):{" "}
                    <strong className="text-amber-300">{legacyCount}</strong> customers still
                    finishing this cycle. They&apos;ll upgrade automatically after redeeming.
                  </>
                )}
              </span>
            </div>
            {legacyExpanded ? (
              <ChevronUp className="size-4 shrink-0 text-zinc-400" />
            ) : (
              <ChevronDown className="size-4 shrink-0 text-zinc-400" />
            )}
          </button>

          {legacyExpanded && lifecycle?.legacy_breakdown && (
            <div className="mt-2.5 space-y-1.5 border-t border-amber-500/20 pt-2 text-[11px] text-zinc-300">
              {lifecycle.legacy_breakdown.map((item) => (
                <div key={item.offer_version_id} className="flex items-center justify-between">
                  <span>
                    v{item.version}: {item.target_stamps} {ar ? "أختام" : "stamps"} (
                    {ar ? item.reward_title_ar || item.reward_title_en : item.reward_title_en})
                  </span>
                  <span className="font-mono font-bold text-amber-300">
                    {item.count} {ar ? "عميل" : "customers"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SPLIT HERO GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        {/* LEFT COLUMN: Counter QR (Desktop only — mobile opens via top bar) & Recent Activity */}
        <div className="lg:col-span-2 space-y-6 order-2 lg:order-1">
          {/* Desktop-only Counter Stand QR Card */}
          <div className="hidden md:block rounded-2xl border border-zinc-800/80 bg-zinc-900/70 backdrop-blur-md p-6 shadow-xl space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-zinc-800">
              <div className="flex items-center gap-3">
                <div className="size-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
                  <QrCode className="size-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-white tracking-tight">
                    {ar ? "رمز ستاند الكاشير ورابط الانضمام" : "Counter Stand QR & Join Link"}
                  </h3>
                  <p className="text-xs text-zinc-300">
                    {ar
                      ? "رابط دائم لا يتغير أبداً حتى عند تحديث العرض أو الألوان."
                      : "Permanent counter QR. Never needs reprinting when you edit colors or offers."}
                  </p>
                </div>
              </div>

              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 self-start sm:self-auto">
                <span className="size-1.5 rounded-full bg-emerald-400" />
                {ar ? "نشط ودائم" : "Permanent & Live"}
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 items-center">
              <div className="flex flex-col items-center justify-center p-4 rounded-xl bg-zinc-950/80 border border-zinc-800/80">
                <div className="rounded-lg p-2.5 bg-white shadow-md">
                  <LocalQrCode
                    text={joinUrl}
                    size={160}
                    onReady={(canvas) => setCanvasInstance(canvas)}
                  />
                </div>
                <span dir="ltr" className="mt-2.5 text-[11px] font-mono text-zinc-300">
                  /join/{business.slug}
                </span>
              </div>

              <div className="sm:col-span-2 space-y-3.5">
                <div className="rounded-xl border border-zinc-800 bg-zinc-950/60 p-3 flex items-center justify-between gap-2">
                  <div className="truncate font-mono text-xs text-zinc-200" dir="ltr">
                    {joinUrl}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={copyJoinLink}
                    className="shrink-0 h-8 text-xs text-emerald-400 hover:text-emerald-300 hover:bg-emerald-500/10"
                  >
                    <Copy className="size-3.5 me-1.5" />
                    {ar ? "نسخ" : "Copy"}
                  </Button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                  <Button
                    onClick={handleDownloadQr}
                    className="h-10 text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white shadow-md"
                  >
                    <Download className="size-4 me-2" />
                    {ar ? "تحميل رمز QR (PNG)" : "Download QR (PNG)"}
                  </Button>

                  <Button
                    asChild
                    variant="outline"
                    className="h-10 text-xs border-zinc-700 bg-zinc-800/50 hover:bg-zinc-800 text-zinc-200"
                  >
                    <a href={joinUrl} target="_blank" rel="noopener noreferrer">
                      <ExternalLink className="size-4 me-2" />
                      {ar ? "فتح صفحة العميل" : "Open Join Page"}
                    </a>
                  </Button>
                </div>

                <p className="text-[11px] text-zinc-300 leading-relaxed">
                  {ar
                    ? "لا يحتاج العميل لتحميل أي تطبيق. يمسح الرمز بالكاميرا وتُضاف البطاقة فوراً إلى Apple Wallet أو Google Wallet."
                    : "Zero app downloads required. Customers scan and save directly to Apple Wallet or Google Wallet in seconds."}
                </p>
              </div>
            </div>
          </div>

          {/* Recent Customer Activity Feed */}
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/70 backdrop-blur-md p-5 sm:p-6 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <Clock className="size-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-white tracking-tight">
                  {ar ? "أحدث عمليات ونشاط العملاء" : "Recent Customer Activity"}
                </h3>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onNavigateTab("customers")}
                className="text-xs text-zinc-300 hover:text-white p-0 h-auto"
              >
                {ar ? "عرض الكل في العملاء" : "View all in Customers"}
              </Button>
            </div>

            {analyticsQuery.isLoading ? (
              <div className="flex h-28 items-center justify-center">
                <Loader2 className="size-5 animate-spin text-zinc-400" />
              </div>
            ) : (analytics?.recent ?? []).length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-800 p-8 text-center space-y-2">
                <div className="size-10 rounded-full bg-zinc-800/60 border border-zinc-700 text-zinc-300 flex items-center justify-center mx-auto">
                  <Stamp className="size-5" />
                </div>
                <p className="text-xs text-zinc-300 font-medium">
                  {ar
                    ? "لم يتم تسجيل عمليات بعد. افتح شاشة الكاشير وامنح أول ختم!"
                    : "No transactions recorded yet. Open Cashier Scanner and award your first stamp."}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  asChild
                  className="mt-2 text-xs border-zinc-700 bg-zinc-800/80 text-zinc-100"
                >
                  <a href="/scan" target="_blank" rel="noopener noreferrer">
                    {ar ? "شاشة الكاشير" : "Cashier Scanner"}
                  </a>
                </Button>
              </div>
            ) : (
              <div className="divide-y divide-zinc-800/60">
                {analytics!.recent.slice(0, 5).map((tx) => (
                  <div
                    key={tx.id}
                    className="flex items-center justify-between py-3 text-xs transition-colors hover:bg-zinc-800/30 px-2 rounded-lg"
                  >
                    <div className="flex items-center gap-3">
                      <div
                        className={`size-8 rounded-xl flex items-center justify-center shrink-0 ${
                          tx.action === "redeem"
                            ? "bg-purple-500/10 text-purple-300 border border-purple-500/20"
                            : "bg-emerald-500/10 text-emerald-400 border border-emerald-500/20"
                        }`}
                      >
                        {tx.action === "redeem" ? (
                          <Gift className="size-4" />
                        ) : (
                          <Stamp className="size-4" />
                        )}
                      </div>
                      <div>
                        <div className="font-semibold text-white">
                          {tx.action === "redeem"
                            ? ar
                              ? "استبدال مكافأة مكتملة"
                              : "Reward Redeemed"
                            : tx.action === "points"
                              ? ar
                                ? `+${tx.pointsDelta ?? 0} نقطة`
                                : `+${tx.pointsDelta ?? 0} pts`
                              : ar
                                ? `+${tx.stampDelta ?? 1} ختم ولاء`
                                : `+${tx.stampDelta ?? 1} loyalty stamp`}
                        </div>
                        <div className="text-[11px] text-zinc-300">
                          {ar ? tx.branchNameAr : tx.branchNameEn} ·{" "}
                          {ar ? tx.staffNameAr : tx.staffNameEn}
                        </div>
                      </div>
                    </div>

                    <span className="text-[11px] text-zinc-300 font-mono">
                      {formatDate(tx.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* RIGHT COLUMN: Live Active Pass Preview (above the fold on mobile) */}
        <div className="lg:col-span-1 lg:sticky lg:top-20 space-y-4 order-1 lg:order-2">
          <div className="rounded-2xl border border-zinc-800/80 bg-zinc-900/70 backdrop-blur-md p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-emerald-400" />
                <h3 className="text-sm font-bold text-white tracking-tight">
                  {ar ? "البطاقة النشطة حالياً" : "Live Active Pass"}
                </h3>
              </div>
              <div
                role="group"
                aria-label={ar ? "وضع معاينة الباقة" : "Preview tier mode"}
                className="inline-flex rounded-lg border border-zinc-700/80 bg-zinc-950/70 p-0.5 text-[11px] font-semibold"
              >
                <button
                  type="button"
                  aria-pressed={previewTier === "free"}
                  onClick={() => setPreviewTier("free")}
                  className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                    previewTier === "free"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {ar ? "مجاني" : "Free"}
                </button>
                <button
                  type="button"
                  aria-pressed={previewTier === "pro"}
                  onClick={() => setPreviewTier("pro")}
                  className={`rounded-md px-2 py-0.5 transition-colors cursor-pointer ${
                    previewTier === "pro"
                      ? "bg-amber-500/20 text-amber-300"
                      : "text-zinc-400 hover:text-zinc-200"
                  }`}
                >
                  {ar ? "برو" : "Pro"}
                </button>
              </div>
            </div>

            <div className="pt-1">
              <PassPreview
                design={livePassDesign}
                locale={ar ? "ar" : "en"}
                showToggle={false}
                previewTier={previewTier}
              />
            </div>

            <Button
              onClick={() => onNavigateTab("designer")}
              className="w-full h-11 text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700/80 shadow-md flex items-center justify-center gap-2"
            >
              <span>{ar ? "تعديل في استوديو البطاقة" : "Edit in Card Studio"}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
