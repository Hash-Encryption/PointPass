import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { User } from "@supabase/supabase-js";
import { toast } from "sonner";
import { PortalNav } from "@/components/PortalNav";
import { AuthSignIn } from "@/components/AuthSignIn";
import { OperationsPanel } from "@/components/OperationsPanel";
import { AnalyticsPanel } from "@/components/AnalyticsPanel";
import { OwnerOverview } from "@/components/dashboard/OwnerOverview";
import { ManagerOverview } from "@/components/dashboard/ManagerOverview";
import { CustomersPanel } from "@/components/dashboard/CustomersPanel";
import { JoinQrPanel } from "@/components/dashboard/JoinQrPanel";
import { PlanBillingPanel } from "@/components/dashboard/PlanBillingPanel";
import { CashiersPinModal, RecoverCustomerPassModal } from "@/components/dashboard/OwnerModals";
import { MobileCardStudio } from "@/components/dashboard/MobileCardStudio";
import { PassPreview, type PassDesign } from "@/components/PassPreview";
import { TargetStampsPicker } from "@/components/TargetStampsPicker";
import {
  BILINGUAL_REWARD_PRESETS,
  EmojiIcon,
  FINAL_STAMP_ICON_ITEMS,
  STAMP_ICON_ITEMS,
} from "@/lib/emoji-assets";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { resolveBilingualText, useLocale } from "@/lib/i18n";
import { supabase } from "@/lib/supabase";
import { PASS_TEMPLATES, autoContrast, type ProgramType } from "@/constants/defaultTemplates";
import {
  FREE_TIER_PRESETS,
  getStoredWalletTier,
  isProPlan,
  nearestFreeColorPreset,
  parsePassTemplateMeta,
  resolveRestaurantBranding,
  serializePassTemplateMeta,
  setStoredWalletTier,
  STAMP_ICONS,
  STRIP_STYLES,
  syncRewardTextWithTargetStamps,
  WALLET_COLOR_PRESETS,
  type FinalStampIconKey,
  type StripStyle,
  type WalletColorPreset,
  type WalletTierMode,
} from "@/lib/wallet-tier";
import { CURATED_TEMPLATES, type CuratedTemplate } from "@/components/onboarding/LoyaltySetupStep";
import {
  publishOfferVersionUpdate,
  sendWalletPush,
  syncCosmeticDesignUpdate,
} from "@/lib/wallet.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { LocalQrCode, downloadQrCanvas } from "@/components/LocalQrCode";
import {
  Activity,
  AlertTriangle,
  Building2,
  Copy,
  CreditCard,
  Download,
  Edit3,
  ExternalLink,
  Globe,
  KeyRound,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  QrCode,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Store,
  Trash2,
  UserCheck,
  Users,
  Zap,
} from "lucide-react";
import { isOwner, isManager, isCashier, type OperationsAccess } from "@/lib/access";

export const Route = createFileRoute("/dashboard")({
  head: () => ({
    meta: [
      { title: "لوحة التاجر | Merchant Dashboard — PointPass" },
      {
        name: "description",
        content:
          "Design wallet passes, run loyalty programs, manage cashier PINs, geofence alerts and push campaigns.",
      },
      { property: "og:title", content: "Merchant Dashboard — PointPass" },
      {
        property: "og:description",
        content: "Pass designer with live Apple & Google Wallet previews plus analytics.",
      },
    ],
  }),
  component: MerchantDashboard,
});

type Business = {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  logo_url: string | null;
  brand_color: string;
  accent_color: string;
  program_type: ProgramType;
  offer_ar: string | null;
  offer_en: string | null;
  target_stamps: number | null;
  sar_per_point: number | null;
  points_per_reward: number;
  latitude: number | null;
  longitude: number | null;
  geo_text_ar: string | null;
  geo_text_en: string | null;
  template_id?: string | null;
  plan?: string | null;
};

function MerchantDashboard() {
  const { locale, t, toggle } = useLocale();
  const ar = locale === "ar";
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [businessId, setBusinessId] = useState("");
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [tierMode, setTierMode] = useState<WalletTierMode>(getStoredWalletTier);
  const [studioPreviewTier, setStudioPreviewTier] = useState<WalletTierMode>(getStoredWalletTier);
  const [colorPreset, setColorPreset] = useState<WalletColorPreset>("dark");
  const [stripStyle, setStripStyle] = useState<StripStyle>("pizzatown");
  const [stampIcon, setStampIcon] = useState<string>("⭐");
  const [finalStampIcon, setFinalStampIcon] = useState<FinalStampIconKey | null>(null);
  const [activeTemplateId, setActiveTemplateId] = useState<string>("blank");
  const [showQrModal, setShowQrModal] = useState(false);
  const [qrModalCanvas, setQrModalCanvas] = useState<HTMLCanvasElement | null>(null);

  const [program, setProgram] = useState<ProgramType>("stamp");
  const tpl = PASS_TEMPLATES[program];

  const [design, setDesign] = useState<PassDesign>({
    businessName: "",
    businessNameEn: "",
    logoUrl: null,
    background: "#059669",
    accent: "#F59E0B",
    headline: "",
    headlineEn: "",
    subline: "مكافأتك الجاية على بُعد زيارة",
    sublineEn: "Thanks for your loyalty",
    program: "stamp",
    targetStamps: 9,
    sarPerPoint: 10,
    pointsPerReward: 100,
    progress: 1,
  });

  const [pin, setPin] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [geoAr, setGeoAr] = useState("");
  const [geoEn, setGeoEn] = useState("");
  const [pushAr, setPushAr] = useState("");
  const [pushEn, setPushEn] = useState("");
  const [reminders, setReminders] = useState({ d14: true, d30: true, d60: false });
  const [sending, setSending] = useState(false);
  const [activeTab, setActiveTab] = useState("overview");
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [newPassword, setNewPassword] = useState("");
  const [updatingPassword, setUpdatingPassword] = useState(false);
  const [showCashiersModal, setShowCashiersModal] = useState(false);
  const [recoverModal, setRecoverModal] = useState<{
    open: boolean;
    passInstanceId?: string | null;
    label?: string | null;
  }>({ open: false });
  const [showPublishRuleModal, setShowPublishRuleModal] = useState(false);
  const [rulePreviewCounts, setRulePreviewCounts] = useState({
    midCycle: 0,
    zeroStamp: 0,
    unlockedRewards: 0,
  });
  const [publishingRule, setPublishingRule] = useState(false);

  useEffect(() => {
    function onTierChange(e: Event) {
      const custom = e as CustomEvent<WalletTierMode>;
      if (custom.detail) setTierMode(custom.detail);
    }
    window.addEventListener("pointpass:tier-change", onTierChange);
    return () => window.removeEventListener("pointpass:tier-change", onTierChange);
  }, []);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setUser(data.session?.user ?? null);
      setAuthReady(true);
    });
    if (
      typeof window !== "undefined" &&
      (window.location.hash.includes("type=recovery") ||
        window.location.hash.includes("type=invite"))
    ) {
      setShowResetPassword(true);
    }
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      setUser(session?.user ?? null);
      setAuthReady(true);
      if (event === "PASSWORD_RECOVERY") {
        setShowResetPassword(true);
      }
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  const adminRoleQuery = useQuery({
    queryKey: ["dashboard-admin-role", user?.id],
    enabled: Boolean(user),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", user!.id)
        .eq("role", "super_admin")
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  const businessesQuery = useQuery({
    queryKey: ["merchant-businesses", user?.id],
    enabled:
      Boolean(user) && adminRoleQuery.isSuccess && adminRoleQuery.data?.role !== "super_admin",
    queryFn: async () => {
      const columns =
        "id,slug,name_ar,name_en,logo_url,brand_color,accent_color,program_type,offer_ar,offer_en,target_stamps,sar_per_point,points_per_reward,latitude,longitude,geo_text_ar,geo_text_en,template_id,plan";

      const { data: owned, error } = await supabase
        .from("businesses")
        .select(columns)
        .eq("owner_id", user!.id)
        .eq("status", "active")
        .order("created_at", { ascending: true });
      if (error) throw error;
      if (owned && owned.length > 0) return owned as Business[];

      // Fallback for active staff/managers explicitly assigned to a business
      const { data: memberships, error: staffErr } = await supabase
        .from("staff_members")
        .select("business_id")
        .eq("auth_user_id", user!.id)
        .eq("status", "active");
      if (staffErr) throw staffErr;

      const assignedBusinessIds = Array.from(
        new Set((memberships ?? []).map((row) => row.business_id).filter(Boolean)),
      );
      if (assignedBusinessIds.length === 0) return [];

      const { data: staffBusinesses, error: staffBizErr } = await supabase
        .from("businesses")
        .select(columns)
        .in("id", assignedBusinessIds)
        .eq("status", "active")
        .order("created_at", { ascending: true });
      if (staffBizErr) throw staffBizErr;
      return (staffBusinesses ?? []) as Business[];
    },
  });

  const businesses = businessesQuery.data ?? [];
  const business = businesses.find((item) => item.id === businessId) ?? businesses[0] ?? null;
  const isPro = isProPlan(business?.plan);
  const effectiveTierMode: WalletTierMode = isPro ? tierMode : "free";

  const joinUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/join/${business?.slug ?? ""}`
      : `https://pointpass.pages.dev/join/${business?.slug ?? ""}`;

  function copyJoinLink() {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(joinUrl);
      toast.success(ar ? "تم نسخ رابط الانضمام!" : "Join link copied to clipboard!");
    }
  }

  useEffect(() => {
    if (!business) return;
    if (!businessId) setBusinessId(business.id);
    setProgram("stamp");
    const meta = parsePassTemplateMeta(business.template_id, business.brand_color);
    const resolved = resolveRestaurantBranding({
      brandColor: business.brand_color,
      accentColor: business.accent_color,
      templateId: business.template_id,
      offerEn: business.offer_en,
      offerAr: business.offer_ar,
      nameEn: business.name_en,
      nameAr: business.name_ar,
    });

    setStampIcon(resolved.stampEmoji);
    setFinalStampIcon(resolved.finalStampIcon);
    setStripStyle(resolved.stripStyle);
    setColorPreset(resolved.colorPreset);
    setActiveTemplateId(meta.baseId || "blank");
    const nextTierMode: WalletTierMode =
      isProPlan(business.plan) && business.template_id?.includes("tier-")
        ? resolved.tierMode
        : "free";
    setTierMode(nextTierMode);
    setStudioPreviewTier(nextTierMode);

    setDesign({
      businessName: business.name_ar ?? "",
      businessNameEn: business.name_en ?? "",
      logoUrl: business.logo_url,
      background: business.brand_color || resolved.brandHex,
      accent: business.accent_color || resolved.accentHex,
      headline: business.offer_ar ?? "",
      headlineEn: business.offer_en ?? "",
      subline: "مكافأتك الجاية على بُعد زيارة",
      sublineEn: "Thanks for your loyalty",
      program: "stamp",
      targetStamps: business.target_stamps ?? 9,
      sarPerPoint: business.sar_per_point ?? 10,
      pointsPerReward: business.points_per_reward,
      progress: 1,
    });
    setPin("");
    setLat(business.latitude === null ? "" : String(business.latitude));
    setLng(business.longitude === null ? "" : String(business.longitude));
    setGeoAr(business.geo_text_ar ?? "");
    setGeoEn(business.geo_text_en ?? "");
    setLogoFile(null);
  }, [business, businessId]);

  const automationQuery = useQuery({
    queryKey: ["business-automations", business?.id],
    enabled: Boolean(business),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("business_automations")
        .select("inactive_14_enabled,inactive_30_enabled,inactive_60_enabled")
        .eq("business_id", business!.id)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    if (!automationQuery.data) return;
    setReminders({
      d14: automationQuery.data.inactive_14_enabled,
      d30: automationQuery.data.inactive_30_enabled,
      d60: automationQuery.data.inactive_60_enabled,
    });
  }, [automationQuery.data]);

  const accessQuery = useQuery({
    queryKey: ["dashboard-access", business?.id, user?.id],
    enabled: Boolean(business?.id) && Boolean(user?.id),
    queryFn: async () => {
      const { data, error } = await supabase
        .rpc("operations_access", { _business_id: business!.id })
        .single();
      if (error) throw error;
      return data as OperationsAccess;
    },
  });

  const onboardingQuery = useQuery({
    queryKey: ["dashboard-onboarding-check", business?.id],
    enabled: Boolean(business?.id),
    queryFn: async () => {
      try {
        const { data, error } = await supabase
          .from("business_onboarding")
          .select("step,completed")
          .eq("business_id", business!.id)
          .maybeSingle();
        if (error) return null;
        return data as { step: string; completed: boolean } | null;
      } catch {
        return null;
      }
    },
  });

  const operationalRole = accessQuery.data?.operational_role;
  const isOwnerUser = isOwner(operationalRole);
  const isManagerUser = isManager(operationalRole);
  const isCashierUser = isCashier(operationalRole);
  const managedBranchIds = useMemo(
    () => accessQuery.data?.managed_branch_ids ?? [],
    [accessQuery.data?.managed_branch_ids],
  );

  const branchesQuery = useQuery({
    queryKey: ["dashboard-branches", business?.id],
    enabled: Boolean(business?.id),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("branches")
        .select("id,name_ar,name_en,status")
        .eq("business_id", business!.id)
        .eq("status", "active")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return data ?? [];
    },
  });

  const assignedBranches = useMemo(() => {
    const all = branchesQuery.data ?? [];
    if (isOwnerUser) return all;
    return all.filter((b) => managedBranchIds.includes(b.id));
  }, [isOwnerUser, branchesQuery.data, managedBranchIds]);

  const lockedBranchId = useMemo(() => {
    if (isManagerUser && managedBranchIds.length === 1) {
      return managedBranchIds[0];
    }
    return null;
  }, [isManagerUser, managedBranchIds]);

  const [managerBranchId, setManagerBranchId] = useState<string | null>(null);

  useEffect(() => {
    if (lockedBranchId) {
      setManagerBranchId(lockedBranchId);
    }
  }, [lockedBranchId]);

  useEffect(() => {
    if (
      accessQuery.isSuccess &&
      !isOwnerUser &&
      (activeTab === "designer" ||
        activeTab === "pin" ||
        activeTab === "geo" ||
        activeTab === "push" ||
        activeTab === "qr" ||
        activeTab === "billing")
    ) {
      setActiveTab("overview");
    }
  }, [accessQuery.isSuccess, isOwnerUser, activeTab]);

  function applyTemplate(tpl: CuratedTemplate) {
    setActiveTemplateId(tpl.id);
    setColorPreset(tpl.colorPreset);
    setStampIcon(tpl.icon);
    setDesign((d) => ({
      ...d,
      background: tpl.background,
      accent: tpl.accent,
      headline: tpl.rewardAr,
      headlineEn: tpl.rewardEn,
      targetStamps: tpl.targetStamps,
    }));
  }

  const fg = useMemo(() => autoContrast(design.background), [design.background]);
  function applyProgram(next: ProgramType) {
    setProgram(next);
    const template = PASS_TEMPLATES[next];
    setDesign((d) => ({
      ...d,
      program: next,
      background: template.colors.background,
      accent: template.colors.accent,
      headline: template.program.reward.ar,
      headlineEn: template.program.reward.en,
      targetStamps: template.program.targetStamps ?? d.targetStamps,
      sarPerPoint: template.program.sarPerPoint ?? d.sarPerPoint,
      pointsPerReward: template.program.pointsPerReward ?? d.pointsPerReward,
    }));
  }

  function onLogo(file: File | undefined) {
    if (!file) return;
    setLogoFile(file);
    const reader = new FileReader();
    reader.onload = () => setDesign((d) => ({ ...d, logoUrl: String(reader.result) }));
    reader.readAsDataURL(file);
  }

  async function updateBusiness(values: Record<string, unknown>, successMessage: string) {
    if (!business) return false;
    setSaving(true);
    const { error } = await supabase.from("businesses").update(values).eq("id", business.id);
    setSaving(false);
    if (error) {
      toast.error(error.message);
      return false;
    }
    await businessesQuery.refetch();
    toast.success(successMessage);
    return true;
  }

  const isRuleEdit = Boolean(
    business &&
    (design.targetStamps !== (business.target_stamps ?? 8) ||
      (design.headlineEn ?? "").trim() !== (business.offer_en ?? "").trim() ||
      (design.headline ?? "").trim() !== (business.offer_ar ?? "").trim()),
  );

  const hasUnsavedChanges = useMemo(() => {
    if (!business) return false;
    const resolved = resolveRestaurantBranding({
      brandColor: business.brand_color,
      accentColor: business.accent_color,
      templateId: business.template_id,
      offerEn: business.offer_en,
      offerAr: business.offer_ar,
      nameEn: business.name_en,
      nameAr: business.name_ar,
    });
    return (
      isRuleEdit ||
      Boolean(logoFile) ||
      design.logoUrl !== business.logo_url ||
      (design.businessName ?? "").trim() !== (business.name_ar ?? "").trim() ||
      (design.businessNameEn ?? "").trim() !== (business.name_en ?? "").trim() ||
      stampIcon !== resolved.stampEmoji ||
      finalStampIcon !== resolved.finalStampIcon ||
      colorPreset !== resolved.colorPreset ||
      stripStyle !== resolved.stripStyle ||
      effectiveTierMode !== resolved.tierMode ||
      design.background !== (business.brand_color || resolved.brandHex) ||
      design.accent !== (business.accent_color || resolved.accentHex)
    );
  }, [
    business,
    isRuleEdit,
    logoFile,
    design.logoUrl,
    design.businessName,
    design.businessNameEn,
    design.background,
    design.accent,
    stampIcon,
    finalStampIcon,
    colorPreset,
    stripStyle,
    effectiveTierMode,
  ]);

  async function resolveDesignAssets() {
    if (!business) return null;
    let logoUrl = design.logoUrl;
    if (logoFile) {
      const extension = logoFile.name.split(".").pop()?.toLowerCase() || "png";
      const path = `${business.id}/logo-${Date.now()}.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from("business-assets")
        .upload(path, logoFile, { contentType: logoFile.type });
      if (uploadError) {
        toast.error(uploadError.message);
        return null;
      }
      logoUrl = supabase.storage.from("business-assets").getPublicUrl(path).data.publicUrl;
    }
    const syncedPreset: WalletColorPreset =
      effectiveTierMode === "pro"
        ? nearestFreeColorPreset(design.background)
        : colorPreset || nearestFreeColorPreset(design.background);
    // Preserve Pro custom hex, accent, logo URL, and strip style even while issuing on Free tier.
    const effectiveBrandColor = design.background || FREE_TIER_PRESETS[syncedPreset];
    const effectiveAccentColor = design.accent || WALLET_COLOR_PRESETS[syncedPreset].accent;

    const metaString = serializePassTemplateMeta({
      baseId: activeTemplateId,
      stampIcon,
      finalStampIcon,
      stripStyle,
      colorPreset: syncedPreset,
      tierMode: effectiveTierMode,
      brandColor: effectiveBrandColor,
    });

    setColorPreset(syncedPreset);
    setTierMode(effectiveTierMode);
    setStoredWalletTier(effectiveTierMode);

    return {
      logoUrl,
      effectiveBrandColor,
      effectiveAccentColor,
      metaString,
    };
  }

  async function saveDesign() {
    if (!business) return;
    const activeName = ar ? design.businessName.trim() : design.businessNameEn.trim();
    const fallbackName = ar ? design.businessNameEn.trim() : design.businessName.trim();
    if (!activeName && !fallbackName) {
      toast.error(ar ? "يرجى إدخال اسم المنشأة" : "Please enter your store name");
      return;
    }
    const activeReward = ar ? design.headline.trim() : design.headlineEn.trim();
    const fallbackReward = ar ? design.headlineEn.trim() : design.headline.trim();
    if (isRuleEdit && !activeReward && !fallbackReward) {
      toast.error(ar ? "يرجى إدخال عنوان المكافأة" : "Please enter a reward title");
      return;
    }

    if (isRuleEdit) {
      // Load live counts for the Publish New Offer Version? confirmation modal
      const { data: lc } = await supabase.rpc("get_offer_lifecycle_summary", {
        _business_id: business.id,
      });
      const summary = lc as {
        mid_cycle_count?: number;
        zero_stamp_count?: number;
        unlocked_rewards_count?: number;
      } | null;
      setRulePreviewCounts({
        midCycle: summary?.mid_cycle_count ?? 0,
        zeroStamp: summary?.zero_stamp_count ?? 0,
        unlockedRewards: summary?.unlocked_rewards_count ?? 0,
      });
      setShowPublishRuleModal(true);
      return;
    }

    const assets = await resolveDesignAssets();
    if (!assets) return;

    setSaving(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session?.access_token) {
        const res = await syncCosmeticDesignUpdate({
          data: {
            accessToken: session.access_token,
            businessId: business.id,
            nameEn: design.businessNameEn.trim() || design.businessName.trim() || business.name_en,
            nameAr: design.businessName.trim() || design.businessNameEn.trim() || business.name_ar,
            brandColor: assets.effectiveBrandColor,
            accentColor: assets.effectiveAccentColor,
            logoUrl: assets.logoUrl ?? null,
            templateId: assets.metaString,
          },
        });
        toast.success(
          ar
            ? `تم حفظ التصميم وتحديث ${res.syncedPasses} بطاقة نشطة تلقائياً بدون إزعاج العملاء.`
            : `Look saved! Silently synced ${res.syncedPasses} active passes.`,
        );
        await businessesQuery.refetch();
        setActiveTab("overview");
        return;
      }
      await updateBusiness(
        {
          name_ar: design.businessName,
          name_en: design.businessNameEn,
          logo_url: assets.logoUrl,
          brand_color: assets.effectiveBrandColor,
          accent_color: assets.effectiveAccentColor,
          template_id: assets.metaString,
        },
        ar ? "تم حفظ التصميم بنجاح" : "Look saved!",
      );
      setActiveTab("overview");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : ar ? "تعذر حفظ التصميم" : "Failed to save look",
      );
    } finally {
      setSaving(false);
    }
  }

  async function confirmPublishNewOffer() {
    if (!business) return;
    const assets = await resolveDesignAssets();
    if (!assets) return;

    setPublishingRule(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        throw new Error(ar ? "يرجى تسجيل الدخول مجدداً" : "Please sign in again");
      }
      const res = await publishOfferVersionUpdate({
        data: {
          accessToken: session.access_token,
          businessId: business.id,
          targetStamps: design.targetStamps,
          rewardTitleEn: design.headlineEn.trim() || null,
          rewardTitleAr: design.headline.trim() || null,
          nameEn: design.businessNameEn.trim() || design.businessName.trim() || business.name_en,
          nameAr: design.businessName.trim() || design.businessNameEn.trim() || business.name_ar,
          brandColor: assets.effectiveBrandColor,
          accentColor: assets.effectiveAccentColor,
          logoUrl: assets.logoUrl ?? null,
          templateId: assets.metaString,
        },
      });
      setShowPublishRuleModal(false);
      toast.success(
        ar
          ? `تم نشر الإصدار v${res.version}! تم تحديث ${res.migratedCount} عميل جديد وحماية ${res.legacyProtectedCount} عميل في منتصف الدورة.`
          : `Published offer v${res.version}! Updated ${res.migratedCount} zero-stamp customers and protected ${res.legacyProtectedCount} mid-cycle holders.`,
      );
      await businessesQuery.refetch();
      setActiveTab("overview");
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : ar
            ? "تعذر نشر العرض الجديد"
            : "Failed to publish offer",
      );
    } finally {
      setPublishingRule(false);
    }
  }

  async function saveReminder(key: "d14" | "d30" | "d60", enabled: boolean) {
    if (!business) return;
    if (!isPro) {
      toast.info(
        ar
          ? "التذكيرات التلقائية متاحة في باقة Pro قريباً."
          : "Automated reminders are Pro — Coming Soon.",
      );
      return;
    }
    const next = { ...reminders, [key]: enabled };
    setReminders(next);
    const { error } = await supabase.from("business_automations").upsert({
      business_id: business.id,
      inactive_14_enabled: next.d14,
      inactive_30_enabled: next.d30,
      inactive_60_enabled: next.d60,
      updated_at: new Date().toISOString(),
    });
    if (error) {
      setReminders(reminders);
      toast.error(error.message);
      return;
    }
    toast.success(ar ? "تم تحديث الأتمتة" : "Automation updated");
  }

  async function broadcast(segment: "all" | "inactive_14" | "inactive_30" | "inactive_60") {
    if (!business) return;
    if (!isPro) {
      toast.info(
        ar ? "حملات الإشعارات متاحة في باقة Pro قريباً." : "Push campaigns are Pro — Coming Soon.",
      );
      return;
    }
    setSending(true);
    try {
      const {
        data: { session },
        error: refreshError,
      } = await supabase.auth.refreshSession();

      if (refreshError || !session) {
        throw new Error(
          ar ? "انتهت الجلسة. سجل الدخول مرة أخرى." : "Session expired. Sign in again.",
        );
      }

      const res = await sendWalletPush({
        data: {
          accessToken: session.access_token,
          businessId: business.id,
          slug: business.slug,
          titleAr: design.businessName,
          titleEn: design.businessNameEn,
          bodyAr: pushAr,
          bodyEn: pushEn,
          segment,
        },
      });
      if (res.ok) toast.success(ar ? "تم إرسال الحملة" : "Campaign sent");
      else
        toast.error(
          ar ? "تعذر الإرسال — تحقق من مفتاح WalletWallet" : "Send failed — check WalletWallet key",
        );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : ar ? "خطأ في الشبكة" : "Network error");
    } finally {
      setSending(false);
    }
  }

  if (!authReady) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <Loader2 className="size-7 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthSignIn
        ar={ar}
        redirectPath="/dashboard"
        title={ar ? "تسجيل دخول التاجر" : "Merchant sign in"}
        description={
          ar
            ? "استخدم حساب التاجر المرتبط بمنشأتك."
            : "Use the merchant account assigned to your business."
        }
      />
    );
  }

  if (adminRoleQuery.isLoading || businessesQuery.isLoading) {
    return (
      <div className="grid min-h-screen place-items-center bg-background">
        <Loader2 className="size-7 animate-spin text-primary" />
      </div>
    );
  }

  if (adminRoleQuery.data?.role === "super_admin") {
    return <Navigate to="/admin" replace />;
  }

  // Phase 4: A genuine new user without any business relationship enters onboarding
  if (businessesQuery.isSuccess && businesses.length === 0) {
    return <Navigate to="/onboarding" replace />;
  }

  if (adminRoleQuery.isError || businessesQuery.isError || !business) {
    return (
      <div className="grid min-h-screen place-items-center bg-background px-4">
        <div className="panel max-w-md p-6 text-center">
          <ShieldAlert className="mx-auto size-9 text-destructive" />
          <h1 className="mt-4 text-xl font-bold">
            {ar ? "لا توجد منشأة مرتبطة" : "No business assigned"}
          </h1>
          <p className="mt-2 text-sm text-muted-foreground" role="alert">
            {adminRoleQuery.error?.message ??
              businessesQuery.error?.message ??
              (ar
                ? "اطلب من المشرف ربط حسابك بمنشأة."
                : "Ask an administrator to assign your account to a business.")}
          </p>
          <Button className="mt-5" variant="outline" onClick={() => supabase.auth.signOut()}>
            {ar ? "تسجيل الخروج" : "Sign out"}
          </Button>
        </div>
      </div>
    );
  }

  if (accessQuery.isSuccess && isCashierUser) {
    return <Navigate to="/scan" replace />;
  }

  // Phase 4: An Owner with an incomplete onboarding business resumes onboarding
  const hasConfiguredPass = Boolean(
    business?.template_id && (business?.offer_en?.trim() || business?.offer_ar?.trim()),
  );

  if (
    isOwnerUser &&
    onboardingQuery.isSuccess &&
    onboardingQuery.data &&
    !onboardingQuery.data.completed &&
    !hasConfiguredPass
  ) {
    return <Navigate to="/onboarding" replace />;
  }

  return (
    <div className="min-h-[100dvh]" dir={ar ? "rtl" : "ltr"}>
      {showResetPassword && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-background/80 backdrop-blur-xs px-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setUpdatingPassword(true);
              const { error } = await supabase.auth.updateUser({ password: newPassword });
              setUpdatingPassword(false);
              if (error) {
                toast.error(error.message);
              } else {
                toast.success(
                  ar ? "تم تحديث كلمة المرور بنجاح!" : "Password updated successfully!",
                );
                setShowResetPassword(false);
                setNewPassword("");
                if (typeof window !== "undefined") {
                  window.history.replaceState(null, "", window.location.pathname);
                }
              }
            }}
            className="panel w-full max-w-sm space-y-4 p-6 shadow-xl"
          >
            <div>
              <h2 className="text-lg font-bold">
                {ar ? "تعيين كلمة مرور جديدة" : "Set New Password"}
              </h2>
              <p className="mt-1 text-xs text-muted-foreground">
                {ar
                  ? "أدخل كلمة المرور الجديدة لحساب التاجر الخاص بك."
                  : "Enter a new password for your merchant account."}
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="reset-new-password">
                {ar ? "كلمة المرور الجديدة" : "New Password"}
              </Label>
              <Input
                id="reset-new-password"
                type="password"
                required
                minLength={6}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                dir="ltr"
                placeholder="••••••••"
              />
            </div>
            <div className="flex gap-2">
              <Button className="w-full" type="submit" disabled={updatingPassword}>
                {updatingPassword ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : ar ? (
                  "حفظ كلمة المرور"
                ) : (
                  "Save Password"
                )}
              </Button>
              <Button type="button" variant="outline" onClick={() => setShowResetPassword(false)}>
                {ar ? "إلغاء" : "Cancel"}
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Sleek Dark Command Center Header (Slim ~52px on mobile, 3-Action Bar on desktop) */}
      <header className="sticky top-0 z-40 w-full border-b border-zinc-800/80 bg-zinc-950/95 backdrop-blur-xl">
        <div className="mx-auto flex h-[54px] md:h-auto md:py-3 max-w-7xl items-center justify-between gap-2 px-3 sm:px-8">
          {/* Brand & Store Selector */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="size-8 md:size-10 rounded-xl bg-gradient-to-tr from-emerald-600 via-emerald-500 to-emerald-400 text-zinc-950 flex items-center justify-center font-black shadow-[0_0_15px_rgba(16,185,129,0.25)] ring-1 ring-emerald-300/40 shrink-0">
              <CreditCard className="size-4 md:size-5 stroke-[2.5]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-extrabold text-white text-sm md:text-base tracking-tight truncate max-w-[155px] sm:max-w-none">
                  {resolveBilingualText(business.name_en, business.name_ar, locale, business.slug)}
                </h1>
                {effectiveTierMode === "pro" ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-amber-500/10 text-amber-400 border border-amber-500/20 shrink-0">
                    <Zap className="size-3" />
                    Pro
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] sm:text-[11px] font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 shrink-0">
                    <ShieldCheck className="size-3" />
                    Free
                  </span>
                )}
              </div>
              {businesses.length > 1 ? (
                <div className="hidden md:flex items-center gap-1.5 mt-0.5">
                  <span className="text-[11px] text-zinc-400">{ar ? "التبديل:" : "Switch:"}</span>
                  <select
                    id="active-business"
                    className="text-xs text-zinc-200 bg-transparent border-0 p-0 focus:ring-0 cursor-pointer font-medium hover:text-white"
                    value={business.id}
                    onChange={(event) => setBusinessId(event.target.value)}
                  >
                    {businesses.map((item) => (
                      <option key={item.id} value={item.id} className="bg-zinc-900 text-white">
                        {ar ? item.name_ar : item.name_en}
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div
                  dir="ltr"
                  className="hidden md:block text-[11px] text-zinc-400 font-mono truncate max-w-[240px]"
                >
                  /join/{business.slug}
                </div>
              )}
            </div>
          </div>

          {/* Desktop 3-Action Bar + Distinct Owner Recovery + Language & Sign Out */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Desktop-only 3 Core Actions */}
            <div className="hidden md:flex items-center gap-2">
              <Button
                asChild
                size="sm"
                className="h-9 px-3.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-500 text-white shadow-xs"
              >
                <a href="/scan" target="_blank" rel="noopener noreferrer">
                  <Smartphone className="size-3.5 me-1.5" />
                  <span>{ar ? "شاشة الكاشير" : "Cashier Scanner"}</span>
                </a>
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowQrModal(true)}
                className="h-9 px-3 text-xs font-semibold border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100"
              >
                <QrCode className="size-3.5 me-1.5 text-emerald-400" />
                <span>{ar ? "باركود الطاولة" : "Counter QR"}</span>
              </Button>

              {isOwnerUser && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setShowCashiersModal(true)}
                  className="h-9 px-3 text-xs font-semibold border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-100"
                >
                  <KeyRound className="size-3.5 me-1.5 text-zinc-300" />
                  <span>{ar ? "الكاشيرات" : "Cashiers"}</span>
                </Button>
              )}

              {/* Visually separated Owner Recovery action (Amber/Outline, distinct from green Counter QR) */}
              {isOwnerUser && (
                <>
                  <span className="mx-1 h-5 w-px bg-zinc-800" aria-hidden="true" />
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setRecoverModal({ open: true })}
                    className="h-9 px-3 text-xs font-semibold border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300"
                  >
                    <UserCheck className="size-3.5 me-1.5" />
                    <span>{ar ? "استعادة بطاقة عميل" : "Recover Customer Pass"}</span>
                  </Button>
                </>
              )}
            </div>

            {/* Language Switcher */}
            <Button
              size="sm"
              variant="ghost"
              onClick={toggle}
              className="h-9 px-2.5 text-xs font-semibold text-zinc-200 hover:text-white hover:bg-zinc-900"
            >
              <Globe className="size-3.5 me-1 text-zinc-300" />
              <span>{ar ? "EN" : "العربية"}</span>
            </Button>

            {/* Sign Out (Desktop header; on mobile lives cleanly in Settings tab) */}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => supabase.auth.signOut()}
              className="hidden md:inline-flex h-9 px-2 text-xs text-zinc-300 hover:text-red-400 hover:bg-red-500/10"
              title={ar ? "تسجيل الخروج" : "Sign out"}
            >
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 sm:px-8 py-4 md:py-6 pb-24 md:pb-8">
        <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4 md:space-y-6">
          <div className="hidden md:flex items-center justify-between gap-2 overflow-x-auto pb-1 border-b border-zinc-800">
            <TabsList className="bg-zinc-900/80 border border-zinc-800/80 p-1 rounded-xl h-auto flex flex-nowrap shrink-0">
              <TabsTrigger
                value="overview"
                className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
              >
                <LayoutDashboard className="me-1.5 size-4 text-emerald-400" />
                {ar ? "نظرة عامة" : "Overview"}
              </TabsTrigger>
              {isOwnerUser && (
                <TabsTrigger
                  value="designer"
                  className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
                >
                  <Edit3 className="me-1.5 size-4 text-blue-400" />
                  {ar ? "استوديو البطاقة" : "Card Studio"}
                </TabsTrigger>
              )}
              <TabsTrigger
                value="customers"
                className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
              >
                <Users className="me-1.5 size-4 text-purple-400" />
                {ar ? "العملاء" : "Customers"}
              </TabsTrigger>
              {isOwnerUser && (
                <TabsTrigger
                  value="push"
                  className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
                >
                  <Sparkles className="me-1.5 size-4 text-amber-400" />
                  {ar ? "الحملات والإشعارات" : "Campaigns & Push"}
                  {!isPro && (
                    <span className="ms-1.5 inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
                      <Lock className="size-2.5" />
                      Pro
                    </span>
                  )}
                </TabsTrigger>
              )}
              <TabsTrigger
                value="operations"
                className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
              >
                <Building2 className="me-1.5 size-4 text-teal-400" />
                {ar ? "الفروع والفريق" : "Locations & Team"}
              </TabsTrigger>
              {isOwnerUser && (
                <TabsTrigger
                  value="billing"
                  className="data-[state=active]:bg-zinc-800 data-[state=active]:text-white text-xs px-3.5 py-2 rounded-lg font-medium text-zinc-400"
                >
                  <CreditCard className="me-1.5 size-4 text-indigo-400" />
                  {ar ? "الإعدادات والاشتراك" : "Settings & Billing"}
                </TabsTrigger>
              )}
            </TabsList>
            {isOwnerUser && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRecoverModal({ open: true })}
                className="md:hidden shrink-0 h-9 border-amber-500/40 bg-amber-500/10 px-2.5 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20"
              >
                <RotateCcw className="size-3.5 me-1" />
                {ar ? "استعادة بطاقة" : "Recover Pass"}
              </Button>
            )}
          </div>

          {/* Main Overview Tab */}
          <TabsContent value="overview" className="mt-4 space-y-6">
            {isOwnerUser ? (
              <OwnerOverview
                business={business}
                ar={ar}
                onNavigateTab={(tab) => setActiveTab(tab)}
                onOpenQrModal={() => setShowQrModal(true)}
                design={design}
                tierMode={effectiveTierMode}
                colorPreset={colorPreset}
                stripStyle={stripStyle}
                stampIcon={stampIcon}
                finalStampIcon={finalStampIcon}
              />
            ) : (
              <ManagerOverview
                businessId={business.id}
                ar={ar}
                selectedBranchId={managerBranchId}
                onBranchChange={setManagerBranchId}
                assignedBranches={assignedBranches}
                onNavigateTab={(tab) => setActiveTab(tab)}
              />
            )}
          </TabsContent>

          {/* Customers Tab */}
          <TabsContent value="customers" className="mt-6 space-y-6">
            <CustomersPanel
              businessId={business.id}
              ar={ar}
              isOwnerUser={isOwnerUser}
              lockedBranchId={lockedBranchId}
              assignedBranches={assignedBranches}
              onRecoverCustomer={(passInstanceId, label) =>
                setRecoverModal({ open: true, passInstanceId, label })
              }
            />
          </TabsContent>

          {/* Customer Join & Local QR Tab (Owner only) */}
          {isOwnerUser ? (
            <TabsContent value="qr" className="mt-6 space-y-6">
              <JoinQrPanel
                slug={business.slug}
                businessName={ar ? business.name_ar : business.name_en}
                ar={ar}
              />
            </TabsContent>
          ) : null}

          {/* Pass designer */}
          {isOwnerUser ? (
            <>
              <TabsContent value="designer" className="mt-2 md:mt-4">
                <MobileCardStudio
                  ar={ar}
                  uiLocale={locale}
                  design={design}
                  stampIcon={stampIcon}
                  finalStampIcon={finalStampIcon}
                  colorPreset={colorPreset}
                  stripStyle={stripStyle}
                  tierMode={effectiveTierMode}
                  isPro={isPro}
                  activeTemplateId={activeTemplateId}
                  isRuleEdit={isRuleEdit}
                  hasUnsavedChanges={hasUnsavedChanges}
                  saving={saving}
                  onUpdateDesign={(patch) => setDesign((prev) => ({ ...prev, ...patch }))}
                  onStampIconChange={(emoji) => setStampIcon(emoji)}
                  onFinalStampIconChange={(key) => setFinalStampIcon(key)}
                  onColorPresetChange={(preset) => {
                    setColorPreset(preset);
                    setActiveTemplateId("custom");
                  }}
                  onStripStyleChange={(style) => setStripStyle(style)}
                  onTierModeChange={(mode) => {
                    if (mode === "pro" && !isPro) return;
                    if (mode === "free") {
                      setColorPreset(nearestFreeColorPreset(design.background));
                    }
                    setTierMode(mode);
                    setStoredWalletTier(mode);
                  }}
                  onApplyTemplate={applyTemplate}
                  onLogoSelect={onLogo}
                  onLogoClear={() => {
                    setLogoFile(null);
                    setDesign((prev) => ({ ...prev, logoUrl: null }));
                  }}
                  onSaveAndPublish={() => void saveDesign()}
                />

                <div className="hidden md:grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
                <div className="panel space-y-6 p-6">
                  {/* Top Bar: Studio Header & Active Mode Badge */}
                  <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
                    <div className="flex items-center gap-2.5">
                      <div className="size-9 rounded-xl bg-muted/60 border border-border text-primary flex items-center justify-center shrink-0">
                        <Edit3 className="size-4" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-base font-bold text-foreground">
                            {ar ? "استوديو تصميم البطاقة" : "Card Design Studio"}
                          </h2>
                          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                            <span className="size-1.5 rounded-full bg-emerald-400" />
                            {ar ? "بطاقة حيّة · QR دائم" : "Live Pass · Permanent QR"}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5">
                          {ar
                            ? "التعديلات الشكلية تتحدث تلقائياً على جميع البطاقات النشطة دون تغيير باركود الطاولة."
                            : "Visual edits sync silently to all active passes. Your Counter QR never changes."}
                        </p>
                      </div>
                    </div>

                    <div
                      role="group"
                      aria-label={ar ? "وضع المحرر" : "Editor tier mode"}
                      className="inline-flex rounded-xl border border-border bg-muted/40 p-1 shrink-0"
                    >
                      <button
                        type="button"
                        aria-pressed={effectiveTierMode === "free"}
                        onClick={() => {
                          setColorPreset(nearestFreeColorPreset(design.background));
                          setTierMode("free");
                          setStoredWalletTier("free");
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                          effectiveTierMode === "free"
                            ? "bg-background text-emerald-600 dark:text-emerald-400 shadow-xs border border-emerald-500/30"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <ShieldCheck className="size-3.5" />
                        <span>{ar ? "البسيط (مجاني)" : "Simple (Free)"}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!isPro}
                        aria-pressed={effectiveTierMode === "pro"}
                        onClick={() => {
                          if (!isPro) return;
                          setTierMode("pro");
                          setStoredWalletTier("pro");
                        }}
                        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                          !isPro
                            ? "text-muted-foreground/70 cursor-not-allowed opacity-80"
                            : effectiveTierMode === "pro"
                              ? "bg-background text-amber-600 dark:text-amber-400 shadow-xs border border-amber-500/30 cursor-pointer"
                              : "text-muted-foreground hover:text-foreground cursor-pointer"
                        }`}
                      >
                        <Zap className="size-3.5" />
                        <span>{ar ? "استوديو برو" : "Pro Studio"}</span>
                        {!isPro && (
                          <span className="rounded-full bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 text-[10px] font-bold text-amber-400">
                            {ar ? "Pro — قريباً" : "Pro — Coming Soon"}
                          </span>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* 1. Curated Templates Grid */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <Label className="text-xs font-semibold flex items-center gap-1.5">
                        <Sparkles className="size-3.5 text-primary" />
                        <span>
                          {ar ? "نماذج جاهزة حسب نشاطك" : "Curated Templates by Industry"}
                        </span>
                      </Label>
                      <span className="text-[11px] text-muted-foreground font-mono">
                        {CURATED_TEMPLATES.find((t) => t.id === activeTemplateId)?.[
                          ar ? "labelAr" : "labelEn"
                        ] || (ar ? "مخصص" : "Custom")}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {CURATED_TEMPLATES.map((tpl) => {
                        const isActive = activeTemplateId === tpl.id;
                        return (
                          <button
                            type="button"
                            key={tpl.id}
                            onClick={() => applyTemplate(tpl)}
                            className={`flex items-center gap-2 rounded-xl border p-2 text-start transition-all ${
                              isActive
                                ? "border-primary/50 bg-primary/10 shadow-xs ring-1 ring-primary/30"
                                : "border-border bg-card/60 hover:border-border/80 hover:bg-muted/40"
                            }`}
                          >
                            <span className="grid size-8 place-items-center rounded-lg bg-muted text-sm shrink-0">
                              <EmojiIcon icon={tpl.pillIcon} size={18} />
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold text-foreground truncate">
                                {ar ? tpl.labelAr : tpl.labelEn}
                              </div>
                              <div className="flex items-center gap-1 mt-0.5">
                                <span
                                  className="size-2 rounded-full shrink-0"
                                  style={{ backgroundColor: tpl.background }}
                                />
                                <span
                                  className="size-2 rounded-full shrink-0"
                                  style={{ backgroundColor: tpl.accent }}
                                />
                                <span className="text-[10px] text-muted-foreground font-mono">
                                  {tpl.targetStamps} {ar ? "أختام" : "stamps"}
                                </span>
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Unified Bilingual Store Name & Reward Title (Active UI language first as required, second language always visible as optional) */}
                  <div className="grid gap-4 sm:grid-cols-2">
                    {/* Store Name Stack */}
                    <div className="space-y-3 rounded-2xl border border-border bg-muted/20 p-3.5">
                      {ar ? (
                        <>
                          <div className="space-y-1">
                            <Label htmlFor="nameAr" className="text-xs font-semibold">
                              اسم المنشأة (بالعربية) <span className="text-emerald-400">*</span>
                            </Label>
                            <Input
                              id="nameAr"
                              dir="rtl"
                              className="text-right"
                              value={design.businessName}
                              onChange={(e) =>
                                setDesign({ ...design, businessName: e.target.value })
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor="nameEn"
                              className="text-xs font-medium text-muted-foreground"
                            >
                              اسم المنشأة بالإنجليزية (اختياري، يظهر لعملاء الإنجليزية)
                            </Label>
                            <Input
                              id="nameEn"
                              dir="ltr"
                              value={design.businessNameEn}
                              onChange={(e) =>
                                setDesign({ ...design, businessNameEn: e.target.value })
                              }
                            />
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="space-y-1">
                            <Label htmlFor="nameEn" className="text-xs font-semibold">
                              Business Name (English) <span className="text-emerald-400">*</span>
                            </Label>
                            <Input
                              id="nameEn"
                              dir="ltr"
                              value={design.businessNameEn}
                              onChange={(e) =>
                                setDesign({ ...design, businessNameEn: e.target.value })
                              }
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor="nameAr"
                              className="text-xs font-medium text-muted-foreground"
                            >
                              Arabic Business Name (Optional, shown to AR customers)
                            </Label>
                            <Input
                              id="nameAr"
                              dir="rtl"
                              className="text-right"
                              value={design.businessName}
                              onChange={(e) =>
                                setDesign({ ...design, businessName: e.target.value })
                              }
                            />
                          </div>
                        </>
                      )}
                    </div>

                    {/* Reward Title Stack */}
                    <div className="space-y-3 rounded-2xl border border-border bg-muted/20 p-3.5">
                      {ar ? (
                        <>
                          <div className="space-y-1">
                            <Label htmlFor="headAr" className="text-xs font-semibold">
                              عنوان المكافأة (بالعربية) <span className="text-emerald-400">*</span>
                            </Label>
                            <Input
                              id="headAr"
                              dir="rtl"
                              className="text-right"
                              value={design.headline}
                              onChange={(e) => setDesign({ ...design, headline: e.target.value })}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor="headEn"
                              className="text-xs font-medium text-muted-foreground"
                            >
                              عنوان المكافأة بالإنجليزية (اختياري، يظهر لعملاء الإنجليزية)
                            </Label>
                            <Input
                              id="headEn"
                              dir="ltr"
                              value={design.headlineEn}
                              onChange={(e) => setDesign({ ...design, headlineEn: e.target.value })}
                            />
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="space-y-1">
                            <Label htmlFor="headEn" className="text-xs font-semibold">
                              Reward Title (English) <span className="text-emerald-400">*</span>
                            </Label>
                            <Input
                              id="headEn"
                              dir="ltr"
                              value={design.headlineEn}
                              onChange={(e) => setDesign({ ...design, headlineEn: e.target.value })}
                            />
                          </div>
                          <div className="space-y-1">
                            <Label
                              htmlFor="headAr"
                              className="text-xs font-medium text-muted-foreground"
                            >
                              Arabic Reward Title (Optional, shown to AR customers)
                            </Label>
                            <Input
                              id="headAr"
                              dir="rtl"
                              className="text-right"
                              value={design.headline}
                              onChange={(e) => setDesign({ ...design, headline: e.target.value })}
                            />
                          </div>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Stamp Program Controls */}
                  {program !== "points" ? (
                    <div className="space-y-4">
                      {/* Compact 2-Column Row: Target Stamps + Stamp Icon */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 bg-muted/40 p-3.5 rounded-2xl border border-border">
                        {/* Target Stamps 1-30 */}
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold">
                            {ar ? "عدد الأختام المطلوبة" : "Target Stamps"}
                          </Label>
                          <TargetStampsPicker
                            value={design.targetStamps}
                            ar={ar}
                            variant="surface"
                            onChange={(next) =>
                              setDesign((prev) => ({
                                ...prev,
                                targetStamps: next,
                                headlineEn: syncRewardTextWithTargetStamps(
                                  prev.headlineEn,
                                  prev.targetStamps,
                                  next,
                                ),
                                headline: syncRewardTextWithTargetStamps(
                                  prev.headline,
                                  prev.targetStamps,
                                  next,
                                ),
                              }))
                            }
                          />
                        </div>

                        {/* Stamp Icon */}
                        <div className="space-y-1.5">
                          <Label className="text-xs font-semibold">
                            {ar ? "رمز الختم" : "Stamp Icon"}
                          </Label>
                          <div className="flex flex-wrap gap-2 py-0.5">
                            {STAMP_ICON_ITEMS.map((item) => {
                              const selected = stampIcon === item.emoji || stampIcon === item.key;
                              return (
                                <button
                                  type="button"
                                  key={item.key}
                                  onClick={() => setStampIcon(item.emoji)}
                                  title={ar ? item.labelAr : item.labelEn}
                                  aria-label={ar ? item.labelAr : item.labelEn}
                                  className={`size-9 rounded-xl transition-all flex items-center justify-center shrink-0 cursor-pointer ${
                                    selected
                                      ? "bg-background border-2 border-primary shadow-xs scale-105"
                                      : "bg-background border border-border text-foreground hover:border-border/80"
                                  }`}
                                >
                                  <EmojiIcon icon={item.key} size={22} />
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Final Stamp Selector (Full Width Row) */}
                        <div className="space-y-1.5 sm:col-span-2 pt-2 border-t border-border/70">
                          <Label className="text-xs font-semibold">
                            {ar ? "الختم الأخير (المكافأة)" : "Final Stamp"}
                          </Label>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setFinalStampIcon(null)}
                              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition-all cursor-pointer ${
                                finalStampIcon === null
                                  ? "border-amber-500 bg-amber-500/15 text-amber-200 ring-1 ring-amber-500/40"
                                  : "bg-background border-border text-muted-foreground hover:text-foreground"
                              }`}
                            >
                              <span className="inline-flex items-center justify-center rounded-full p-0.5 ring-2 ring-amber-400/80">
                                <EmojiIcon icon={stampIcon} size={16} />
                              </span>
                              <span>{ar ? "نفس الختم" : "Same as stamp"}</span>
                            </button>
                            {FINAL_STAMP_ICON_ITEMS.map((item) => {
                              const selected = finalStampIcon === item.key;
                              return (
                                <button
                                  type="button"
                                  key={item.key}
                                  onClick={() => setFinalStampIcon(item.key)}
                                  title={ar ? item.labelAr : item.labelEn}
                                  aria-label={ar ? item.labelAr : item.labelEn}
                                  className={`size-9 rounded-xl border flex items-center justify-center transition-all cursor-pointer ${
                                    selected
                                      ? "border-amber-500 bg-amber-500/15 ring-1 ring-amber-500/40 scale-105"
                                      : "bg-background border-border hover:border-border/80"
                                  }`}
                                >
                                  <EmojiIcon icon={item.key} size={20} />
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        {/* Quick Bilingual Reward Presets */}
                        <div className="space-y-1.5 sm:col-span-2 pt-2 border-t border-border/70">
                          <Label className="text-xs font-semibold">
                            {ar ? "مقترحات سريعة للمكافأة (EN + AR)" : "Quick Reward Presets (EN + AR)"}
                          </Label>
                          <div className="flex flex-wrap gap-1.5">
                            {BILINGUAL_REWARD_PRESETS.map((preset) => (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() =>
                                  setDesign((d) => ({
                                    ...d,
                                    headlineEn: preset.en,
                                    headline: preset.ar,
                                  }))
                                }
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-[11px] font-medium text-foreground hover:bg-muted cursor-pointer"
                              >
                                <EmojiIcon icon={preset.iconKey} size={14} />
                                <span>{ar ? preset.ar : preset.en}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>

                      {/* Free Tier Color Presets (active on WalletWallet Free) */}
                      <div className="space-y-3 bg-muted/30 p-4 rounded-2xl border border-border">
                        <div className="flex items-center justify-between">
                          <div>
                            <Label className="text-xs font-semibold">
                              {ar
                                ? "ألوان المحفظة الرسمية (Wallet Presets)"
                                : "Official Wallet Color Presets"}
                            </Label>
                            <p className="text-[11px] text-muted-foreground mt-0.5">
                              {ar
                                ? "ألوان معتمدة وعالية التباين تُستخدم تلقائياً في الباقة المجانية"
                                : "Native high-contrast presets used automatically on the Free tier"}
                            </p>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-1">
                          {(Object.keys(WALLET_COLOR_PRESETS) as WalletColorPreset[]).map(
                            (key) => {
                              const preset = WALLET_COLOR_PRESETS[key];
                              const isSelected = colorPreset === key;
                              return (
                                <button
                                  type="button"
                                  key={key}
                                  onClick={() => {
                                    setColorPreset(key);
                                    setActiveTemplateId("custom");
                                  }}
                                  style={
                                    isSelected
                                      ? {
                                          borderColor: preset.hex,
                                          backgroundColor: `${preset.hex}1a`,
                                          boxShadow: `0 0 0 1px ${preset.hex}55`,
                                        }
                                      : undefined
                                  }
                                  className={`flex items-center gap-2.5 p-2.5 rounded-xl border text-start transition-all ${
                                    isSelected
                                      ? "text-foreground shadow-xs"
                                      : "border-border bg-card text-muted-foreground hover:border-border/80 hover:text-foreground"
                                  }`}
                                >
                                  <span
                                    className="size-4 rounded-full border border-white/20 shrink-0"
                                    style={{ backgroundColor: preset.hex }}
                                  />
                                  <span className="text-xs font-medium truncate">
                                    {ar ? preset.nameAr : preset.nameEn}
                                  </span>
                                </button>
                              );
                            },
                          )}
                        </div>
                      </div>

                      {/* Pro / Apple Native Controls (always editable & persisted) */}
                      <div className="space-y-4 bg-muted/30 p-4 rounded-2xl border border-border">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-xs font-semibold">
                            {ar
                              ? "نمط شريط الأختام (1080x360 Retina Banner)"
                              : "Strip Layout Style"}
                          </Label>
                          <span className="rounded-md bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-400">
                            {ar ? "Pro / Apple Native" : "Pro / Apple Native"}
                          </span>
                        </div>
                        <div className="space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                            {STRIP_STYLES.map((st) => {
                              const isSelected = stripStyle === st.id;
                              return (
                                <button
                                  type="button"
                                  key={st.id}
                                  onClick={() => setStripStyle(st.id)}
                                  className={`p-3 rounded-xl border text-start transition-all ${
                                    isSelected
                                      ? "border-amber-500 bg-accent text-accent-foreground ring-1 ring-amber-500/40 shadow-xs"
                                      : "border-border bg-card text-muted-foreground hover:border-border/80 hover:text-foreground"
                                  }`}
                                >
                                  <p className="text-xs font-bold text-foreground">
                                    {ar ? st.nameAr : st.nameEn}
                                  </p>
                                  <p className="text-[10px] text-muted-foreground mt-1 line-clamp-2">
                                    {ar ? st.descriptionAr : st.descriptionEn}
                                  </p>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2 pt-2 border-t border-border">
                          <div>
                            <Label htmlFor="bg" className="inline-flex items-center gap-1.5">
                              <span>{ar ? "لون خلفية البطاقة" : "Background color"}</span>
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                                {ar ? "Pro" : "Pro"}
                              </span>
                            </Label>
                            <div className="flex items-center gap-2 mt-1">
                              <Input
                                id="bg"
                                type="color"
                                className="h-10 w-16 p-1 cursor-pointer"
                                value={design.background}
                                onChange={(e) => {
                                  const nextHex = e.target.value;
                                  setDesign({ ...design, background: nextHex });
                                  setColorPreset(nearestFreeColorPreset(nextHex));
                                  setActiveTemplateId("custom");
                                }}
                              />
                              <Input
                                value={design.background}
                                onChange={(e) => {
                                  const nextHex = e.target.value;
                                  setDesign({ ...design, background: nextHex });
                                  if (/^#[0-9a-fA-F]{6}$/.test(nextHex)) {
                                    setColorPreset(nearestFreeColorPreset(nextHex));
                                  }
                                  setActiveTemplateId("custom");
                                }}
                                dir="ltr"
                                aria-label={ar ? "كود لون الخلفية" : "Background hex"}
                                className="font-mono text-xs h-10 w-24"
                              />
                              <Badge variant="secondary">
                                {ar ? "تباين:" : "Contrast:"} {fg}
                              </Badge>
                            </div>
                            <p className="mt-1.5 text-[11px] text-muted-foreground flex items-center gap-1.5">
                              <span
                                className="inline-block size-2.5 rounded-full border border-white/20"
                                style={{
                                  backgroundColor:
                                    FREE_TIER_PRESETS[nearestFreeColorPreset(design.background)],
                                }}
                              />
                              <span>
                                {ar
                                  ? `نسخة الاحتياط المجانية: ${WALLET_COLOR_PRESETS[nearestFreeColorPreset(design.background)].nameAr}`
                                  : `Free backup preset: ${WALLET_COLOR_PRESETS[nearestFreeColorPreset(design.background)].nameEn}`}
                              </span>
                            </p>
                          </div>
                          <div>
                            <Label htmlFor="ac" className="inline-flex items-center gap-1.5">
                              <span>{ar ? "لون التمييز والأختام" : "Accent color"}</span>
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                                {ar ? "Pro" : "Pro"}
                              </span>
                            </Label>
                            <div className="flex items-center gap-2 mt-1">
                              <Input
                                id="ac"
                                type="color"
                                className="h-10 w-16 p-1 cursor-pointer"
                                value={design.accent}
                                onChange={(e) => {
                                  setDesign({ ...design, accent: e.target.value });
                                  setActiveTemplateId("custom");
                                }}
                              />
                              <Input
                                value={design.accent}
                                onChange={(e) => {
                                  setDesign({ ...design, accent: e.target.value });
                                  setActiveTemplateId("custom");
                                }}
                                dir="ltr"
                                className="font-mono text-xs h-10 w-28"
                              />
                            </div>
                          </div>
                        </div>

                        <div>
                          <Label htmlFor="logo" className="inline-flex items-center gap-1.5">
                            <span>{ar ? "شعار المنشأة" : "Brand logo"}</span>
                            <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-400">
                              {ar ? "Pro / Apple Native" : "Pro / Apple Native"}
                            </span>
                          </Label>
                          <Input
                            id="logo"
                            type="file"
                            accept="image/*"
                            onChange={(e) => onLogo(e.target.files?.[0])}
                            className="mt-1"
                          />
                          <p className="mt-1 text-xs text-muted-foreground">
                            {ar
                              ? "يُحفظ تلقائياً ويفعّل عند الاتصال بحساب Apple Developer"
                              : "Saved automatically and activates when Apple Developer signing is connected"}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : (
                    /* Points Program Controls */
                    <div className="space-y-4">
                      <div>
                        <Label>
                          {ar
                            ? `ريال لكل نقطة: ${design.sarPerPoint}`
                            : `SAR per point: ${design.sarPerPoint}`}
                        </Label>
                        <Slider
                          min={1}
                          max={50}
                          step={1}
                          value={[design.sarPerPoint]}
                          onValueChange={([v]) => setDesign({ ...design, sarPerPoint: v ?? 10 })}
                        />
                      </div>
                      <div>
                        <Label htmlFor="pointsPerReward">
                          {ar ? "النقاط المطلوبة للمكافأة" : "Points required per reward"}
                        </Label>
                        <Input
                          id="pointsPerReward"
                          type="number"
                          min={1}
                          step={1}
                          value={design.pointsPerReward}
                          onChange={(e) =>
                            setDesign({ ...design, pointsPerReward: Number(e.target.value) })
                          }
                        />
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <Label htmlFor="bg">{ar ? "لون الخلفية" : "Background color"}</Label>
                          <div className="flex items-center gap-2 mt-1">
                            <Input
                              id="bg"
                              type="color"
                              className="h-10 w-16 p-1 cursor-pointer"
                              value={design.background}
                              onChange={(e) => setDesign({ ...design, background: e.target.value })}
                            />
                            <Badge variant="secondary">
                              {ar ? "تباين تلقائي:" : "Auto contrast:"} {fg}
                            </Badge>
                          </div>
                        </div>
                        <div>
                          <Label htmlFor="ac">{ar ? "لون التمييز" : "Accent color"}</Label>
                          <Input
                            id="ac"
                            type="color"
                            className="h-10 w-16 p-1 mt-1 cursor-pointer"
                            value={design.accent}
                            onChange={(e) => setDesign({ ...design, accent: e.target.value })}
                          />
                        </div>
                      </div>

                      <div>
                        <Label htmlFor="logo">{ar ? "شعار المنشأة" : "Brand logo"}</Label>
                        <Input
                          id="logo"
                          type="file"
                          accept="image/*"
                          onChange={(e) => onLogo(e.target.files?.[0])}
                          className="mt-1"
                        />
                      </div>
                    </div>
                  )}

                  <div className="pt-3 border-t border-border flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="text-xs text-muted-foreground">
                      {isRuleEdit ? (
                        <span className="text-amber-400 font-medium">
                          {ar
                            ? "تعديل عدد الأختام أو المكافأة سيُنشئ إصدار عرض جديد مع حماية العملاء الحاليين."
                            : "Changing stamp target or reward starts a new offer version while protecting mid-cycle customers."}
                        </span>
                      ) : (
                        <span>
                          {ar
                            ? "التعديلات الشكلية تتحدث تلقائياً على جميع بطاقات العملاء النشطة."
                            : "Visual changes update automatically on all active customer passes."}
                        </span>
                      )}
                    </div>
                    <Button
                      onClick={saveDesign}
                      disabled={saving}
                      className={`gap-2 shrink-0 ${
                        isRuleEdit ? "bg-amber-500 text-zinc-950 hover:bg-amber-400 font-bold" : ""
                      }`}
                    >
                      {saving ? <Loader2 className="size-4 animate-spin" /> : null}
                      <span>
                        {isRuleEdit
                          ? ar
                            ? "نشر عرض جديد"
                            : "Publish New Offer"
                          : ar
                            ? "حفظ التصميم"
                            : "Save Look"}
                      </span>
                    </Button>
                  </div>
                </div>

                <div className="panel p-6 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">
                      {ar ? "معاينة حية مزدوجة" : "Live dual preview"}
                    </h2>
                    <div
                      role="group"
                      aria-label={ar ? "وضع معاينة الباقة" : "Preview tier mode"}
                      className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5 text-[11px] font-semibold"
                    >
                      <button
                        type="button"
                        aria-pressed={studioPreviewTier === "free"}
                        onClick={() => setStudioPreviewTier("free")}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          studioPreviewTier === "free"
                            ? "bg-emerald-500/20 text-emerald-400"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {ar ? "مجاني" : "Free"}
                      </button>
                      <button
                        type="button"
                        aria-pressed={studioPreviewTier === "pro"}
                        onClick={() => setStudioPreviewTier("pro")}
                        className={`rounded-md px-2.5 py-1 transition-colors cursor-pointer ${
                          studioPreviewTier === "pro"
                            ? "bg-amber-500/20 text-amber-400"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {ar ? "برو" : "Pro"}
                      </button>
                    </div>
                  </div>
                  <PassPreview
                    design={{
                      ...design,
                      stampIcon,
                      finalStampIcon,
                      stripStyle,
                      tierMode: studioPreviewTier,
                      colorPreset,
                      progress: design.progress || 1,
                    }}
                    locale={locale}
                    previewTier={studioPreviewTier}
                  />
                </div>
                </div>
              </TabsContent>

              {/* PIN */}
              <TabsContent value="pin" className="panel mt-4 max-w-md space-y-4 p-6">
                <Label htmlFor="pin">
                  {ar ? "رمز الكاشير المكون من ٤ أرقام" : "4-digit cashier PIN"}
                </Label>
                <Input
                  id="pin"
                  inputMode="numeric"
                  maxLength={4}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  className="w-32 text-center text-2xl tracking-[0.5em]"
                />
                <Button
                  disabled={pin.length !== 4 || saving}
                  onClick={async () => {
                    if (
                      await updateBusiness(
                        { cashier_pin: pin },
                        ar ? "تم تحديث رمز الكاشير" : "Cashier PIN updated",
                      )
                    )
                      setPin("");
                  }}
                >
                  {t("save")}
                </Button>
                <p className="text-sm text-muted-foreground">
                  {ar
                    ? "يستخدم موظفو الفرع هذا الرمز لفتح شاشة الماسح /scan"
                    : "Store staff use this PIN to unlock the /scan terminal"}
                </p>
              </TabsContent>
            </>
          ) : null}

          <TabsContent value="operations" className="mt-4">
            <OperationsPanel businessId={business.id} ar={ar} />
          </TabsContent>

          <TabsContent value="analytics" className="mt-4">
            <AnalyticsPanel
              businessId={business.id}
              ar={ar}
              lockedBranchId={
                lockedBranchId || (isManagerUser && managerBranchId ? managerBranchId : undefined)
              }
            />
          </TabsContent>

          {/* Geofence */}
          {isOwnerUser ? (
            <>
              <TabsContent value="geo" className="mt-4 grid gap-6 lg:grid-cols-2">
                <div className="panel space-y-4 p-6">
                  <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                    <div className="flex items-center gap-2 font-semibold">
                      <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide">
                        {ar ? "Pro — قريباً" : "Pro — Coming Soon"}
                      </span>
                      <span>
                        {ar ? "تنبيهات شاشة القفل الجغرافية" : "Geofence Lock-Screen Alerts"}
                      </span>
                    </div>
                    <p className="leading-relaxed opacity-90">
                      {ar
                        ? "ميزة تنبيهات الموقع الجغرافي حصرية لباقة Pro وستتوفر قريباً."
                        : "Geofence lock-screen alerts are a Pro feature — coming soon."}
                    </p>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <Label htmlFor="lat">{ar ? "خط العرض" : "Latitude"}</Label>
                      <Input
                        id="lat"
                        disabled={!isPro}
                        value={lat}
                        onChange={(e) => setLat(e.target.value)}
                      />
                    </div>
                    <div>
                      <Label htmlFor="lng">{ar ? "خط الطول" : "Longitude"}</Label>
                      <Input
                        id="lng"
                        disabled={!isPro}
                        value={lng}
                        onChange={(e) => setLng(e.target.value)}
                      />
                    </div>
                  </div>
                  <div>
                    <Label htmlFor="gAr">{ar ? "نص التنبيه (عربي)" : "Proximity text (AR)"}</Label>
                    <Textarea
                      id="gAr"
                      disabled={!isPro}
                      value={geoAr}
                      onChange={(e) => setGeoAr(e.target.value)}
                      dir="rtl"
                    />
                  </div>
                  <div>
                    <Label htmlFor="gEn">
                      {ar ? "نص التنبيه (إنجليزي)" : "Proximity text (EN)"}
                    </Label>
                    <Textarea
                      id="gEn"
                      disabled={!isPro}
                      value={geoEn}
                      onChange={(e) => setGeoEn(e.target.value)}
                      dir="ltr"
                    />
                  </div>
                  <Button
                    disabled={!isPro || saving}
                    onClick={() => {
                      if (!isPro) return;
                      void updateBusiness(
                        {
                          latitude: lat ? Number(lat) : null,
                          longitude: lng ? Number(lng) : null,
                          geo_text_ar: geoAr,
                          geo_text_en: geoEn,
                        },
                        ar ? "تم حفظ الموقع" : "Location saved",
                      );
                    }}
                  >
                    {saving ? <Loader2 className="size-4 animate-spin" /> : t("save")}
                  </Button>
                </div>
                <div className="panel overflow-hidden">
                  <iframe
                    title="map"
                    className="h-full min-h-80 w-full border-0"
                    src={`https://www.openstreetmap.org/export/embed.html?bbox=${Number(lng) - 0.01}%2C${Number(lat) - 0.01}%2C${Number(lng) + 0.01}%2C${Number(lat) + 0.01}&layer=mapnik&marker=${lat}%2C${lng}`}
                  />
                </div>
              </TabsContent>

              {/* Push */}
              <TabsContent value="push" className="mt-4 grid gap-6 lg:grid-cols-2">
                <div className="panel space-y-4 p-6">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">
                      {ar ? "حملة فورية" : "Instant broadcast"}
                    </h2>
                    {!isPro && (
                      <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-400">
                        {ar ? "Pro — قريباً" : "Pro — Coming Soon"}
                      </span>
                    )}
                  </div>
                  <div>
                    <Label htmlFor="pAr">{ar ? "نص الإشعار (عربي)" : "Message (AR)"}</Label>
                    <Textarea
                      id="pAr"
                      disabled={!isPro}
                      value={pushAr}
                      onChange={(e) => setPushAr(e.target.value)}
                      dir="rtl"
                    />
                  </div>
                  <div>
                    <Label htmlFor="pEn">{ar ? "نص الإشعار (إنجليزي)" : "Message (EN)"}</Label>
                    <Textarea
                      id="pEn"
                      disabled={!isPro}
                      value={pushEn}
                      onChange={(e) => setPushEn(e.target.value)}
                      dir="ltr"
                    />
                  </div>
                  <Button disabled={!isPro || sending} onClick={() => broadcast("all")}>
                    {sending ? "…" : t("send")}
                  </Button>
                </div>

                <div className="panel space-y-4 p-6">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold">
                      {ar ? "تذكيرات الخمول التلقائية" : "Automated inactivity reminders"}
                    </h2>
                    {!isPro && (
                      <span className="inline-flex items-center rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-amber-400">
                        {ar ? "Pro — قريباً" : "Pro — Coming Soon"}
                      </span>
                    )}
                  </div>
                  {(
                    [
                      ["d14", 14, "inactive_14"],
                      ["d30", 30, "inactive_30"],
                      ["d60", 60, "inactive_60"],
                    ] as const
                  ).map(([key, days, segment]) => (
                    <div
                      key={key}
                      className="flex items-center justify-between rounded-lg border border-border p-3"
                    >
                      <div>
                        <p className="font-medium">
                          {ar ? `بعد ${days} يوماً من الخمول` : `After ${days} days inactive`}
                        </p>
                        <button
                          type="button"
                          disabled={!isPro}
                          className="text-xs text-primary underline disabled:opacity-50 disabled:cursor-not-allowed"
                          onClick={() => broadcast(segment)}
                        >
                          {ar ? "إرسال تجريبي الآن" : "Send test now"}
                        </button>
                      </div>
                      <Switch
                        disabled={!isPro}
                        checked={reminders[key]}
                        onCheckedChange={(value) => saveReminder(key, value)}
                      />
                    </div>
                  ))}
                </div>
              </TabsContent>
            </>
          ) : null}

          {/* Analytics */}
          <TabsContent value="analytics" className="mt-4">
            <AnalyticsPanel key={business.id} businessId={business.id} ar={ar} />
          </TabsContent>

          {/* Owner Plan & Billing Tab */}
          {isOwnerUser ? (
            <TabsContent value="billing" className="mt-4">
              <PlanBillingPanel businessId={business.id} ar={ar} />
            </TabsContent>
          ) : null}

          {/* Mobile Cashier Hub Tab */}
          <TabsContent value="cashier_mobile" className="mt-2 space-y-3 md:hidden">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 space-y-3">
              <div>
                <h2 className="text-base font-bold text-white">
                  {ar ? "مركز الكاشير" : "Cashier Hub"}
                </h2>
                <p className="text-xs text-zinc-400 mt-0.5">
                  {ar
                    ? "افتح شاشة المسح أو أدر رموز الموظفين أو ابحث عن بطاقة عميل."
                    : "Launch the scanner, manage staff PINs, or look up a customer pass."}
                </p>
              </div>
              <a
                href="/scan"
                target="_blank"
                rel="noopener noreferrer"
                className="flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-emerald-600 px-4 text-sm font-bold text-white shadow-sm active:scale-[0.98]"
              >
                <Smartphone className="size-4.5" />
                <span>{ar ? "تشغيل شاشة الكاشير" : "Launch Cashier Scanner"}</span>
              </a>
              <div className="grid grid-cols-2 gap-2.5">
                {isOwnerUser && (
                  <button
                    type="button"
                    onClick={() => setShowCashiersModal(true)}
                    className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-xs font-semibold text-zinc-100 cursor-pointer active:scale-[0.98]"
                  >
                    <KeyRound className="size-4 text-emerald-400 shrink-0" />
                    <span className="truncate">{ar ? "رموز الموظفين" : "Staff PINs"}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowQrModal(true)}
                  className="flex min-h-[48px] items-center justify-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-xs font-semibold text-zinc-100 cursor-pointer active:scale-[0.98]"
                >
                  <QrCode className="size-4 text-emerald-400 shrink-0" />
                  <span className="truncate">{ar ? "باركود الطاولة" : "Counter QR"}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setActiveTab("customers")}
                className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/70 px-3 text-xs font-semibold text-zinc-100 cursor-pointer active:scale-[0.98]"
              >
                <Users className="size-4 text-purple-400 shrink-0" />
                <span>{ar ? "سجل العملاء" : "Customer Lookup"}</span>
              </button>
              {isOwnerUser && (
                <button
                  type="button"
                  onClick={() => setRecoverModal({ open: true })}
                  className="flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border border-amber-500/35 bg-amber-500/10 px-3 text-xs font-semibold text-amber-200 cursor-pointer active:scale-[0.98]"
                >
                  <RotateCcw className="size-4 shrink-0" />
                  <span>{ar ? "استعادة بطاقة" : "Recover Pass"}</span>
                </button>
              )}
            </div>
          </TabsContent>

          {/* Mobile Settings Tab */}
          <TabsContent value="settings_mobile" className="mt-2 space-y-4 md:hidden">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/80 p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-bold text-white truncate">
                    {resolveBilingualText(business.name_en, business.name_ar, locale, business.slug)}
                  </p>
                  <p className="text-xs text-zinc-400 truncate" dir="ltr">
                    {user.email}
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                  {effectiveTierMode === "pro" ? "Pro" : ar ? "مجاني" : "Free"}
                </span>
              </div>

              {/* Prominent Language & RTL Switcher */}
              <div className="pt-2 border-t border-zinc-800 space-y-2">
                <p className="text-xs font-semibold text-zinc-300">
                  {ar ? "لغة الواجهة" : "App Language"}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (ar) toggle();
                    }}
                    className={`min-h-[44px] rounded-xl border text-xs font-bold cursor-pointer ${
                      !ar
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    English (LTR)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!ar) toggle();
                    }}
                    className={`min-h-[44px] rounded-xl border text-xs font-bold cursor-pointer ${
                      ar
                        ? "border-emerald-500 bg-emerald-500/15 text-emerald-300"
                        : "border-zinc-800 bg-zinc-950 text-zinc-400"
                    }`}
                  >
                    العربية (RTL)
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 pt-2 border-t border-zinc-800">
                <button
                  type="button"
                  onClick={() => setActiveTab("operations")}
                  className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs font-semibold text-zinc-200 cursor-pointer"
                >
                  <Building2 className="size-3.5 text-teal-400" />
                  <span>{ar ? "الفروع والفريق" : "Locations"}</span>
                </button>
                {isOwnerUser && (
                  <button
                    type="button"
                    onClick={() => setActiveTab("push")}
                    className="flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-950 px-3 text-xs font-semibold text-zinc-200 cursor-pointer"
                  >
                    <Sparkles className="size-3.5 text-amber-400" />
                    <span>{ar ? "الحملات" : "Campaigns"}</span>
                  </button>
                )}
              </div>

              <Button
                type="button"
                variant="outline"
                onClick={() => supabase.auth.signOut()}
                className="h-11 w-full rounded-xl border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
              >
                <LogOut className="size-4 me-2" />
                {ar ? "تسجيل الخروج" : "Sign Out"}
              </Button>
            </div>

            {isOwnerUser && <PlanBillingPanel businessId={business.id} ar={ar} />}
          </TabsContent>
        </Tabs>

        {/* Campaign Delete/Reset Confirmation Modal */}
        {showDeleteModal && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-background/80 backdrop-blur-xs px-4">
            <div className="panel w-full max-w-md space-y-5 p-6 shadow-xl border-destructive/40">
              <div className="flex items-start gap-4">
                <div className="rounded-full bg-destructive/10 p-3 text-destructive">
                  <AlertTriangle className="size-6" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-lg font-bold">
                    {ar
                      ? "هل أنت تأكد من إعادة ضبط الحملة؟"
                      : "Are you sure you want to reset this campaign?"}
                  </h2>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    {ar
                      ? "سيؤدي هذا الإجراء إلى مسح تصميم البطاقة والعرض المخصص لهذه المنشأة. يمكنك إنشاء تصميم جديد في أي وقت."
                      : "This action will clear the current pass design and reward offer settings for this business. You can create a new design anytime."}
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-3 pt-2">
                <Button variant="outline" onClick={() => setShowDeleteModal(false)}>
                  {ar ? "إلغاء" : "Cancel"}
                </Button>
                <Button
                  variant="destructive"
                  disabled={deletingCampaign}
                  onClick={async () => {
                    setDeletingCampaign(true);
                    await updateBusiness(
                      {
                        offer_ar: "",
                        offer_en: "",
                        brand_color: "#059669",
                        accent_color: "#F59E0B",
                        logo_url: null,
                      },
                      ar ? "تمت إعادة ضبط الحملة بنجاح" : "Campaign reset successfully",
                    );
                    setDeletingCampaign(false);
                    setShowDeleteModal(false);
                    setActiveTab("designer");
                  }}
                >
                  {deletingCampaign ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : ar ? (
                    "تأكيد إعادة الضبط"
                  ) : (
                    "Confirm Reset"
                  )}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Counter Stand QR Quick Modal */}
        {showQrModal && (
          <div className="fixed inset-0 z-50 grid place-items-center bg-black/80 backdrop-blur-md px-4">
            <div className="w-full max-w-md rounded-2xl border border-zinc-800 bg-zinc-900 p-6 shadow-2xl space-y-5 text-center">
              <div className="flex items-center justify-between pb-3 border-b border-zinc-800">
                <div className="flex items-center gap-2">
                  <QrCode className="size-5 text-emerald-400" />
                  <h3 className="text-base font-bold text-white">
                    {ar ? "ستاند الكاشير ورابط الانضمام" : "Counter Stand QR & Join Link"}
                  </h3>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowQrModal(false)}
                  className="size-8 p-0 text-zinc-400 hover:text-white"
                >
                  ✕
                </Button>
              </div>

              <div className="flex justify-center p-4 bg-zinc-950 rounded-xl border border-zinc-800">
                <div className="p-3 bg-white rounded-lg shadow-lg">
                  <LocalQrCode
                    text={joinUrl}
                    size={200}
                    onReady={(canvas) => setQrModalCanvas(canvas)}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-800 bg-zinc-950/70 p-3 flex items-center justify-between gap-2">
                <span className="truncate font-mono text-xs text-zinc-300" dir="ltr">
                  {joinUrl}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={copyJoinLink}
                  className="text-xs text-emerald-400 hover:text-emerald-300 shrink-0"
                >
                  <Copy className="size-3.5 me-1" />
                  {ar ? "نسخ" : "Copy"}
                </Button>
              </div>

              <div className="flex gap-2.5">
                <Button
                  onClick={() => {
                    downloadQrCanvas(qrModalCanvas, `${business.slug}-counter-qr.png`);
                    toast.success(ar ? "تم تحميل رمز QR!" : "QR code downloaded!");
                  }}
                  className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs h-10"
                >
                  <Download className="size-4 me-2" />
                  {ar ? "تحميل (PNG)" : "Download (PNG)"}
                </Button>
                <Button
                  asChild
                  variant="outline"
                  className="flex-1 border-zinc-700 bg-zinc-800 text-zinc-200 text-xs h-10"
                >
                  <a href={joinUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-4 me-2" />
                    {ar ? "فتح صفحة العميل" : "Open Join Page"}
                  </a>
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Cashiers PIN Manager Modal */}
        <CashiersPinModal
          open={showCashiersModal}
          onOpenChange={setShowCashiersModal}
          businessId={business.id}
          businessSlug={business.slug}
          businessName={ar ? business.name_ar : business.name_en}
          ar={ar}
        />

        {/* Single-Customer Recovery Modal (Distinct from Counter QR) */}
        <RecoverCustomerPassModal
          open={recoverModal.open}
          onOpenChange={(open) => setRecoverModal((prev) => ({ ...prev, open }))}
          businessId={business.id}
          initialPassInstanceId={recoverModal.passInstanceId}
          initialLabel={recoverModal.label}
          ar={ar}
        />

        {/* Publish New Offer Version Confirmation Modal */}
        <Dialog open={showPublishRuleModal} onOpenChange={setShowPublishRuleModal}>
          <DialogContent
            dir={ar ? "rtl" : "ltr"}
            className="max-w-md border-zinc-800 bg-zinc-950 text-zinc-100"
          >
            <DialogHeader>
              <DialogTitle className="text-base font-bold text-white">
                {ar ? "نشر إصدار جديد من العرض؟" : "Publish New Offer Version?"}
              </DialogTitle>
              <DialogDescription className="text-xs text-zinc-300">
                {ar
                  ? `العرض الجديد: ${design.targetStamps} أختام ← ${design.headline || design.headlineEn}`
                  : `New offer: ${design.targetStamps} stamps -> ${design.headlineEn || design.headline}`}
              </DialogDescription>
            </DialogHeader>

            <ul className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-900/70 p-3.5 text-xs text-zinc-200">
              <li>
                {ar
                  ? `• حماية ${rulePreviewCounts.midCycle} عميل في منتصف الدورة (${rulePreviewCounts.unlockedRewards} مكافأة مكتملة محفوظة دون تغيير).`
                  : `• ${rulePreviewCounts.midCycle} mid-cycle customers protected and ${rulePreviewCounts.unlockedRewards} unlocked rewards stay frozen.`}
              </li>
              <li>
                {ar
                  ? "• يتم ترقية بطاقاتهم تلقائياً للعرض الجديد بعد استبدال مكافأتهم."
                  : "• Mid-cycle cards upgrade automatically to the new offer after redeeming."}
              </li>
              <li>
                {ar
                  ? "• باركود الطاولة الدائم يبقى كما هو دون حاجة لإعادة الطباعة."
                  : "• Your Counter QR stays the same with zero reprinting."}
              </li>
              <li>
                {ar
                  ? `• سيتم تحديث ${rulePreviewCounts.zeroStamp} عميل برصيد 0 ختم فوراً للعرض الجديد.`
                  : `• ${rulePreviewCounts.zeroStamp} zero-stamp customers will switch immediately.`}
              </li>
            </ul>

            <DialogFooter className="gap-2 sm:gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setShowPublishRuleModal(false)}
                className="border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800"
              >
                {ar ? "إلغاء" : "Cancel"}
              </Button>
              <Button
                type="button"
                disabled={publishingRule}
                onClick={confirmPublishNewOffer}
                className="bg-amber-500 font-bold text-zinc-950 hover:bg-amber-400"
              >
                {publishingRule ? <Loader2 className="size-4 animate-spin me-1.5" /> : null}
                {ar ? "تأكيد ونشر الإصدار الجديد" : "Confirm & Publish Version"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </main>

      {/* Mobile Fixed 4-Tab Bottom Navigation Bar (< md, thumb-zone >= 44px targets) */}
      <nav
        aria-label={ar ? "التنقل الرئيسي" : "Main navigation"}
        className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-zinc-800/90 bg-zinc-950/95 backdrop-blur-xl pb-[env(safe-area-inset-bottom)]"
      >
        <div className="grid grid-cols-4 h-[60px] px-1">
          {[
            {
              key: "overview",
              label: ar ? "الرئيسية" : "Home",
              icon: LayoutDashboard,
              active: activeTab === "overview",
            },
            {
              key: isOwnerUser ? "designer" : "customers",
              label: isOwnerUser ? (ar ? "البطاقة" : "Card") : ar ? "العملاء" : "Customers",
              icon: isOwnerUser ? CreditCard : Users,
              active: isOwnerUser ? activeTab === "designer" : activeTab === "customers",
            },
            {
              key: "cashier_mobile",
              label: ar ? "الكاشير" : "Cashier",
              icon: Smartphone,
              active: activeTab === "cashier_mobile" || activeTab === "customers",
            },
            {
              key: "settings_mobile",
              label: ar ? "الإعدادات" : "Settings",
              icon: Globe,
              active:
                activeTab === "settings_mobile" ||
                activeTab === "billing" ||
                activeTab === "operations" ||
                activeTab === "push",
            },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setActiveTab(tab.key)}
                className={`flex min-h-[44px] flex-col items-center justify-center gap-0.5 rounded-xl px-1 text-[10px] font-semibold transition-colors cursor-pointer ${
                  tab.active ? "text-emerald-400" : "text-zinc-400 hover:text-zinc-200"
                }`}
              >
                <Icon className={`size-5 ${tab.active ? "stroke-[2.4]" : "stroke-[1.9]"}`} />
                <span className="truncate max-w-full">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
