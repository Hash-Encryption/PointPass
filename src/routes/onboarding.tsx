import { createFileRoute, useNavigate, Navigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { User } from "@supabase/supabase-js";
import { toast } from "sonner";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  ImagePlus,
  KeyRound,
  Loader2,
  Printer,
  Share2,
  Smartphone,
  Sparkles,
  Trash2,
} from "lucide-react";
import { useLocale, type Locale } from "@/lib/i18n";
import { supabase } from "@/lib/supabase";
import { isManager, isCashier, type OperationsAccess } from "@/lib/access";
import { AuthSignIn } from "@/components/AuthSignIn";
import { OnboardingLayout } from "@/components/onboarding/OnboardingLayout";
import { CURATED_TEMPLATES, type CuratedTemplate } from "@/components/onboarding/LoyaltySetupStep";
import { PassPreview } from "@/components/PassPreview";
import { LocalQrCode, downloadQrCanvas } from "@/components/LocalQrCode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BILINGUAL_REWARD_PRESETS,
  EmojiIcon,
  FINAL_STAMP_ICON_ITEMS,
  STAMP_ICON_ITEMS,
} from "@/lib/emoji-assets";
import { type ProgramType } from "@/constants/defaultTemplates";
import { bootstrapOwnerBusinessFn } from "@/lib/onboarding.functions";
import { saveOnboardingProgressServerFn } from "@/lib/wallet.functions";
import {
  FREE_TIER_PRESETS,
  getDefaultRewardForStampIcon,
  iconToEmoji,
  nearestFreeColorPreset,
  parsePassTemplateMeta,
  serializePassTemplateMeta,
  WALLET_COLOR_PRESETS,
  type FinalStampIconKey,
  type FreeColorPresetKey,
  type PassTierMode,
  type StampIconKey,
  type StripStyleKey,
  type WalletColorPreset,
} from "@/lib/wallet-tier";

export interface V3LoyaltySetupValues {
  businessNameEn: string;
  businessNameAr: string;
  stampsRequired: number;
  rewardNameEn: string;
  rewardNameAr: string;
  stampIcon: StampIconKey;
  finalStampIcon?: FinalStampIconKey | null | undefined;
  stripStyle: StripStyleKey;
  colorPreset: FreeColorPresetKey;
  tierMode: PassTierMode;
  brandColor: string;
  baseTemplateId: string;
}

export function buildV3BusinessPayload(
  userId: string,
  normalizedSlug: string,
  loyaltyValues: V3LoyaltySetupValues,
  phone = "",
  cashierPin = "1234",
) {
  const resolvedColorPreset: FreeColorPresetKey =
    loyaltyValues.tierMode === "free"
      ? loyaltyValues.colorPreset
      : nearestFreeColorPreset(loyaltyValues.brandColor);

  const resolvedBrandColor =
    loyaltyValues.tierMode === "free"
      ? FREE_TIER_PRESETS[resolvedColorPreset]
      : loyaltyValues.brandColor || FREE_TIER_PRESETS[resolvedColorPreset];

  const serializedTemplateId = serializePassTemplateMeta(
    loyaltyValues.baseTemplateId || "default",
    loyaltyValues.stampIcon,
    loyaltyValues.stripStyle,
    {
      colorPreset: resolvedColorPreset,
      tierMode: loyaltyValues.tierMode,
      brandColor: resolvedBrandColor,
      finalStampIcon: loyaltyValues.finalStampIcon ?? null,
    },
  );

  const cleanNameEn =
    loyaltyValues.businessNameEn.trim() ||
    loyaltyValues.businessNameAr.trim() ||
    "PointPass Merchant";
  const cleanNameAr = loyaltyValues.businessNameAr.trim() || cleanNameEn;
  const iconDefaultReward = getDefaultRewardForStampIcon(loyaltyValues.stampIcon);

  return {
    owner_id: userId,
    slug: normalizedSlug,
    name_en: cleanNameEn,
    name_ar: cleanNameAr,
    phone: phone.trim() || null,
    cashier_pin: /^\d{4}$/.test(cashierPin.trim()) ? cashierPin.trim() : "1234",
    target_stamps: loyaltyValues.stampsRequired,
    offer_en: loyaltyValues.rewardNameEn.trim() || iconDefaultReward.en,
    offer_ar: loyaltyValues.rewardNameAr.trim() || iconDefaultReward.ar,
    brand_color: resolvedBrandColor,
    template_id: serializedTemplateId,
  };
}

export const Route = createFileRoute("/onboarding")({
  head: () => ({
    meta: [
      { title: "إعداد المتجر وبطاقة الولاء | PointPass Onboarding" },
      {
        name: "description",
        content: "Set up your digital loyalty card and permanent counter QR in 4 guided steps.",
      },
    ],
  }),
  loader: async () => {
    return { authenticated: false };
  },
  component: OnboardingRoute,
});

type WizardStep = 1 | 2 | 3 | 4;
const STAMP_COUNTS = [5, 6, 7, 8, 9, 10];
const DRAFT_KEY_PREFIX = "pointpass_onboarding_draft_v1:";

interface OnboardingDraft {
  step: WizardStep;
  businessId: string | null;
  slug: string;
  templateId: string;
  colorPreset: WalletColorPreset;
  brandColor: string;
  accentColor: string;
  nameEn: string;
  nameAr: string;
  logoDataUrl: string | null;
  targetStamps: number;
  stampIcon: string;
  finalStampIcon: FinalStampIconKey | null;
  rewardEn: string;
  rewardAr: string;
  cashierPin: string;
}

type OnboardingBusiness = {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  logo_url?: string | null;
  plan: string;
  program_type: ProgramType;
  offer_ar: string | null;
  offer_en: string | null;
  brand_color: string;
  accent_color: string;
  target_stamps: number | null;
  template_id?: string | null;
};

function slugifyStore(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function readDraft(userId: string): Partial<OnboardingDraft> | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(`${DRAFT_KEY_PREFIX}${userId}`);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<OnboardingDraft>;
  } catch {
    return null;
  }
}

function writeDraft(userId: string, draft: OnboardingDraft) {
  if (typeof window === "undefined") return;
  try {
    // Skip persisting oversized base64 logos to avoid exceeding Safari localStorage quota
    const safeDraft: OnboardingDraft = {
      ...draft,
      logoDataUrl:
        draft.logoDataUrl && draft.logoDataUrl.length < 500_000 ? draft.logoDataUrl : null,
    };
    window.localStorage.setItem(`${DRAFT_KEY_PREFIX}${userId}`, JSON.stringify(safeDraft));
  } catch {
    // Ignore storage quota errors
  }
}

function clearDraft(userId: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(`${DRAFT_KEY_PREFIX}${userId}`);
  } catch {
    // Ignore storage errors
  }
}

function OnboardingRoute() {
  const { locale } = useLocale();
  const ar = locale === "ar";
  const navigate = useNavigate();

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [draftHydrated, setDraftHydrated] = useState(false);

  const [step, setStep] = useState<WizardStep>(1);
  const [businessId, setBusinessId] = useState<string | null>(null);
  const [slug, setSlug] = useState("");
  const [templateId, setTemplateId] = useState("coffee");
  const [colorPreset, setColorPreset] = useState<WalletColorPreset>("orange");
  const [brandColor, setBrandColor] = useState(FREE_TIER_PRESETS.orange);
  const [accentColor, setAccentColor] = useState(WALLET_COLOR_PRESETS.orange.accent);
  const [nameEn, setNameEn] = useState("");
  const [nameAr, setNameAr] = useState("");
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [targetStamps, setTargetStamps] = useState(8);
  const [stampIcon, setStampIcon] = useState("☕");
  const [finalStampIcon, setFinalStampIcon] = useState<FinalStampIconKey | null>(null);
  const [rewardEn, setRewardEn] = useState("Free Drink");
  const [rewardAr, setRewardAr] = useState("مشروب مجاني");
  const [cashierPin, setCashierPin] = useState("");

  const [previewLocale, setPreviewLocale] = useState<Locale>(locale);
  const [walletType, setWalletType] = useState<"apple" | "google">("apple");
  const [saving, setSaving] = useState(false);
  const [savingPin, setSavingPin] = useState(false);
  const [pinSaved, setPinSaved] = useState(false);
  const [qrCanvas, setQrCanvas] = useState<HTMLCanvasElement | null>(null);

  useEffect(() => {
    setPreviewLocale(locale);
  }, [locale]);

  useEffect(() => {
    let active = true;
    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setUser(data.session?.user ?? null);
      setAuthReady(true);
    });
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setAuthReady(true);
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, []);

  // Hydrate draft from localStorage once user is known
  useEffect(() => {
    if (!user?.id || draftHydrated) return;
    const saved = readDraft(user.id);
    if (saved) {
      if (saved.step && [1, 2, 3, 4].includes(saved.step)) setStep(saved.step);
      if (saved.businessId) setBusinessId(saved.businessId);
      if (saved.slug) setSlug(saved.slug);
      if (saved.templateId) setTemplateId(saved.templateId);
      if (saved.colorPreset) setColorPreset(saved.colorPreset);
      if (saved.brandColor) setBrandColor(saved.brandColor);
      if (saved.accentColor) setAccentColor(saved.accentColor);
      if (typeof saved.nameEn === "string") setNameEn(saved.nameEn);
      if (typeof saved.nameAr === "string") setNameAr(saved.nameAr);
      if (saved.logoDataUrl) setLogoUrl(saved.logoDataUrl);
      if (saved.targetStamps) setTargetStamps(saved.targetStamps);
      if (saved.stampIcon) setStampIcon(saved.stampIcon);
      if (saved.finalStampIcon !== undefined) setFinalStampIcon(saved.finalStampIcon);
      if (typeof saved.rewardEn === "string") setRewardEn(saved.rewardEn);
      if (typeof saved.rewardAr === "string") setRewardAr(saved.rewardAr);
      if (typeof saved.cashierPin === "string") setCashierPin(saved.cashierPin);
    }
    setDraftHydrated(true);
  }, [user?.id, draftHydrated]);

  // Auto-save draft whenever any field changes
  useEffect(() => {
    if (!user?.id || !draftHydrated) return;
    writeDraft(user.id, {
      step,
      businessId,
      slug,
      templateId,
      colorPreset,
      brandColor,
      accentColor,
      nameEn,
      nameAr,
      logoDataUrl: logoUrl,
      targetStamps,
      stampIcon,
      finalStampIcon,
      rewardEn,
      rewardAr,
      cashierPin,
    });
  }, [
    user?.id,
    draftHydrated,
    step,
    businessId,
    slug,
    templateId,
    colorPreset,
    brandColor,
    accentColor,
    nameEn,
    nameAr,
    logoUrl,
    targetStamps,
    stampIcon,
    finalStampIcon,
    rewardEn,
    rewardAr,
    cashierPin,
  ]);

  const adminRoleQuery = useQuery({
    queryKey: ["onboarding-admin-role", user?.id],
    enabled: Boolean(user),
    queryFn: async () => {
      try {
        const { data, error } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", user!.id)
          .eq("role", "super_admin")
          .is("business_id", null)
          .maybeSingle();
        if (error) return null;
        return data;
      } catch {
        return null;
      }
    },
  });

  const businessQuery = useQuery({
    queryKey: ["onboarding-business-check", user?.id],
    enabled: Boolean(user),
    queryFn: async () => {
      try {
        const { data: businesses, error } = await supabase
          .from("businesses")
          .select(
            "id,slug,name_ar,name_en,logo_url,plan,program_type,offer_ar,offer_en,brand_color,accent_color,target_stamps,template_id",
          )
          .eq("owner_id", user!.id)
          .order("created_at", { ascending: false })
          .limit(1);
        if (error || !businesses || businesses.length === 0) return null;

        const biz = businesses[0] as OnboardingBusiness;
        let onb: { step: string; completed: boolean } | null = null;
        try {
          const { data: onbData } = await supabase
            .from("business_onboarding")
            .select("step,completed")
            .eq("business_id", biz.id)
            .maybeSingle();
          if (onbData) onb = onbData as { step: string; completed: boolean };
        } catch {
          onb = null;
        }
        return { business: biz, onboarding: onb };
      } catch {
        return null;
      }
    },
  });

  const accessQuery = useQuery({
    queryKey: ["onboarding-access", businessQuery.data?.business?.id, user?.id],
    enabled: Boolean(businessQuery.data?.business?.id) && Boolean(user?.id),
    queryFn: async () => {
      try {
        const { data, error } = await supabase
          .rpc("operations_access", { _business_id: businessQuery.data!.business.id })
          .single();
        if (error) return null;
        return data as OperationsAccess;
      } catch {
        return null;
      }
    },
  });

  const operationalRole = accessQuery.data?.operational_role;
  const isManagerUser = isManager(operationalRole);
  const isCashierUser = isCashier(operationalRole);
  const isSuperAdmin = adminRoleQuery.data?.role === "super_admin";

  useEffect(() => {
    if (isSuperAdmin) {
      void navigate({ to: "/admin", replace: true });
      return;
    }
    if (accessQuery.isSuccess) {
      if (isCashierUser) {
        void navigate({ to: "/scan", replace: true });
        return;
      }
      if (isManagerUser) {
        void navigate({ to: "/dashboard", replace: true });
      }
    }
  }, [isSuperAdmin, accessQuery.isSuccess, isCashierUser, isManagerUser, navigate]);

  // Seed state from existing incomplete business if no local draft exists
  useEffect(() => {
    if (!businessQuery.data || !user?.id || !draftHydrated) return;
    const { business, onboarding } = businessQuery.data;

    if (onboarding?.completed) {
      clearDraft(user.id);
      void navigate({ to: "/dashboard", replace: true });
      return;
    }

    setBusinessId(business.id);
    setSlug(business.slug);

    const existingDraft = readDraft(user.id);
    if (!existingDraft?.nameEn && !existingDraft?.nameAr) {
      const meta = parsePassTemplateMeta(business.template_id, business.brand_color);
      setTemplateId(meta.baseId || "coffee");
      setColorPreset(meta.colorPreset);
      setBrandColor(FREE_TIER_PRESETS[meta.colorPreset]);
      setAccentColor(WALLET_COLOR_PRESETS[meta.colorPreset].accent);
      setStampIcon(iconToEmoji(meta.stampIcon));
      setFinalStampIcon(meta.finalStampIcon);
      if (business.name_en) setNameEn(business.name_en);
      if (business.name_ar) setNameAr(business.name_ar);
      if (business.logo_url) setLogoUrl(business.logo_url);
      if (business.target_stamps) setTargetStamps(business.target_stamps);
      if (business.offer_en) setRewardEn(business.offer_en);
      if (business.offer_ar) setRewardAr(business.offer_ar);

      // Map legacy onboarding step values into 4-step wizard
      if (onboarding?.step === "launch" || onboarding?.step === "location") {
        setStep(4);
      } else if (onboarding?.step === "loyalty" || onboarding?.step === "reward") {
        setStep(3);
      } else if (onboarding?.step === "business") {
        setStep(2);
      }
    }
  }, [businessQuery.data, user?.id, draftHydrated, navigate]);

  const joinUrl = useMemo(() => {
    const clean = slug || "my-store";
    if (typeof window !== "undefined") {
      return `${window.location.origin}/join/${clean}`;
    }
    return `https://pointpass.pages.dev/join/${clean}`;
  }, [slug]);

  function selectTemplate(tpl: CuratedTemplate) {
    setTemplateId(tpl.id);
    setColorPreset(tpl.colorPreset);
    setBrandColor(FREE_TIER_PRESETS[tpl.colorPreset]);
    setAccentColor(WALLET_COLOR_PRESETS[tpl.colorPreset].accent);
    setTargetStamps(tpl.targetStamps);
    setStampIcon(tpl.icon);
    setRewardAr(tpl.rewardAr);
    setRewardEn(tpl.rewardEn);
  }

  function handleLogoSelect(file: File | undefined) {
    if (!file) return;
    setLogoFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setLogoUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  }

  async function saveProgramAndAdvanceToLaunch() {
    const cleanEn = nameEn.trim() || nameAr.trim();
    const cleanAr = nameAr.trim() || nameEn.trim();
    if (cleanEn.length < 2 && cleanAr.length < 2) {
      toast.error(ar ? "أدخل اسم نشاطك في الخطوة 2" : "Enter your business name in Step 2");
      setStep(2);
      return;
    }

    const cleanRewardEn = rewardEn.trim() || rewardAr.trim();
    const cleanRewardAr = rewardAr.trim() || rewardEn.trim();
    if (!cleanRewardEn && !cleanRewardAr) {
      toast.error(ar ? "أدخل عنوان المكافأة" : "Please enter a reward title");
      return;
    }

    setSaving(true);
    try {
      const {
        data: { session },
        error: sessionError,
      } = await supabase.auth.getSession();
      if (sessionError || !session) {
        throw new Error(
          ar ? "انتهت الجلسة، سجل الدخول مرة أخرى" : "Session expired. Please sign in again.",
        );
      }

      let activeBizId = businessId;
      let activeSlug = slug;

      if (!activeBizId) {
        const baseSlug = slugifyStore(cleanEn) || `store-${Math.floor(1000 + Math.random() * 9000)}`;
        let created: { business_id: string; slug: string } | null = null;
        try {
          const res = await bootstrapOwnerBusinessFn({
            data: {
              accessToken: session.access_token,
              slug: baseSlug,
              nameAr: cleanAr,
              nameEn: cleanEn,
              plan: "single_location",
            },
          });
          if (res.ok && res.business) {
            created = { business_id: res.business.business_id, slug: res.business.slug };
          }
        } catch {
          // Retry once with short numeric suffix on slug collision
          const retrySlug = `${baseSlug.slice(0, 40)}-${Math.floor(100 + Math.random() * 900)}`;
          const res = await bootstrapOwnerBusinessFn({
            data: {
              accessToken: session.access_token,
              slug: retrySlug,
              nameAr: cleanAr,
              nameEn: cleanEn,
              plan: "single_location",
            },
          });
          if (res.ok && res.business) {
            created = { business_id: res.business.business_id, slug: res.business.slug };
          }
        }
        if (!created) {
          throw new Error(ar ? "تعذر إنشاء المتجر" : "Could not create your store");
        }
        activeBizId = created.business_id;
        activeSlug = created.slug;
        setBusinessId(activeBizId);
        setSlug(activeSlug);
      }

      let uploadedLogoUrl: string | null | undefined = logoUrl?.startsWith("http")
        ? logoUrl
        : logoUrl === null
          ? null
          : undefined;
      if (logoFile && activeBizId) {
        const extension = logoFile.name.split(".").pop()?.toLowerCase() || "png";
        const path = `${activeBizId}/logo-${Date.now()}.${extension}`;
        const { error: uploadError } = await supabase.storage
          .from("business-assets")
          .upload(path, logoFile, { contentType: logoFile.type });
        if (!uploadError) {
          uploadedLogoUrl = supabase.storage.from("business-assets").getPublicUrl(path)
            .data.publicUrl;
          setLogoUrl(uploadedLogoUrl);
          setLogoFile(null);
        }
      }

      const metaString = serializePassTemplateMeta({
        baseId: templateId || "blank",
        stampIcon,
        finalStampIcon,
        stripStyle: "pizzatown",
        colorPreset,
        tierMode: "free",
        brandColor: FREE_TIER_PRESETS[colorPreset],
      });

      await saveOnboardingProgressServerFn({
        data: {
          accessToken: session.access_token,
          businessId: activeBizId,
          step: "launch",
          nameAr: cleanAr,
          nameEn: cleanEn,
          logoUrl: uploadedLogoUrl,
          programType: "stamp",
          brandColor: FREE_TIER_PRESETS[colorPreset],
          accentColor: WALLET_COLOR_PRESETS[colorPreset].accent,
          targetStamps,
          templateId: metaString,
          baseTemplateId: templateId || "blank",
          stampIcon,
          finalStampIcon,
          stripStyle: "pizzatown",
          colorPreset,
          tierMode: "free",
          offerAr: cleanRewardAr,
          offerEn: cleanRewardEn,
          requestedPlan: "single_location",
        },
      });

      toast.success(ar ? "تم حفظ بطاقتك!" : "Your card is ready!");
      setStep(4);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function saveOptionalCashierPin() {
    if (!businessId || !/^\d{4}$/.test(cashierPin)) {
      toast.error(ar ? "أدخل رمزاً من 4 أرقام" : "Enter a 4-digit PIN");
      return;
    }
    setSavingPin(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error(ar ? "انتهت الجلسة" : "Session expired");
      await saveOnboardingProgressServerFn({
        data: {
          accessToken: session.access_token,
          businessId,
          step: "launch",
          cashierPin,
        },
      });
      setPinSaved(true);
      toast.success(ar ? "تم حفظ رمز الكاشير" : "Cashier PIN saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingPin(false);
    }
  }

  async function completeOnboarding() {
    if (!businessId) {
      void navigate({ to: "/dashboard", replace: true });
      return;
    }
    setSaving(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error(ar ? "انتهت الجلسة" : "Session expired");
      await saveOnboardingProgressServerFn({
        data: {
          accessToken: session.access_token,
          businessId,
          step: "completed",
          completed: true,
          ...(/^\d{4}$/.test(cashierPin) && !pinSaved ? { cashierPin } : {}),
        },
      });
      if (user?.id) clearDraft(user.id);
      toast.success(ar ? "مرحباً بك في لوحة التحكم!" : "Welcome to your dashboard!");
      void navigate({ to: "/dashboard", replace: true });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }

  if (isSuperAdmin) return <Navigate to="/admin" replace />;
  if (accessQuery.isSuccess && isCashierUser) return <Navigate to="/scan" replace />;
  if (accessQuery.isSuccess && isManagerUser) return <Navigate to="/dashboard" replace />;

  if (!authReady || (user && (businessQuery.isLoading || adminRoleQuery.isLoading))) {
    return (
      <div className="grid min-h-[100dvh] place-items-center bg-[#09090b]">
        <Loader2 className="size-8 animate-spin text-emerald-400" />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthSignIn
        ar={ar}
        redirectPath="/onboarding"
        defaultMode="signup"
        title={ar ? "ابدأ برنامج ولائك مجاناً" : "Start your loyalty program free"}
        description={
          ar
            ? "بدون بطاقة ائتمانية. بطاقتك جاهزة في أقل من دقيقة."
            : "No credit card needed. Your Wallet pass is ready in under 60 seconds."
        }
      />
    );
  }

  const NextArrow = ar ? ArrowLeft : ArrowRight;
  const BackArrow = ar ? ArrowRight : ArrowLeft;
  const previewBg = FREE_TIER_PRESETS[colorPreset];
  const previewAccent = WALLET_COLOR_PRESETS[colorPreset].accent;
  const shareText = ar
    ? `انضم لبرنامج الولاء في ${nameAr || nameEn} واحصل على بطاقتك الرقمية: ${joinUrl}`
    : `Join ${nameEn || nameAr}'s loyalty card and earn rewards: ${joinUrl}`;
  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(shareText)}`;

  const stepLayoutKey =
    step === 1 ? "industry" : step === 2 ? "identity" : step === 3 ? "stamps" : "launch";

  const stickyPassPreview = (
    <div className="lg:sticky lg:top-[96px] -mx-3 px-3 sm:mx-0 sm:px-0 py-2.5 sm:p-4 bg-zinc-950/95 lg:bg-zinc-900/70 lg:border lg:border-zinc-800 lg:rounded-3xl border-b border-zinc-800/80 shadow-xl sticky top-[62px] z-20">
      <PassPreview
        design={{
          businessName: nameAr,
          businessNameEn: nameEn,
          logoUrl,
          background: previewBg,
          accent: previewAccent,
          headline: rewardAr,
          headlineEn: rewardEn,
          subline: "مكافأتك القادمة قريبة",
          sublineEn: "Thanks for your loyalty",
          program: "stamp",
          targetStamps,
          sarPerPoint: 10,
          pointsPerReward: 100,
          progress: 1,
          stampIcon,
          finalStampIcon,
          stripStyle: "pizzatown",
          tierMode: "free",
          colorPreset,
        }}
        locale={previewLocale}
        walletType={walletType}
        onWalletTypeChange={setWalletType}
        showToggle
        showLocaleToggle
        onLocaleChange={setPreviewLocale}
        compact
      />
    </div>
  );

  return (
    <OnboardingLayout currentStep={stepLayoutKey}>
      <div className="flex-1 flex flex-col justify-between gap-4 pb-20 sm:pb-6">
        {step !== 4 ? (
          <div className="grid gap-4 lg:grid-cols-12 items-start">
            {/* Sticky Live Wallet Pass Preview (~40% top on mobile, side column on desktop) */}
            <div className="lg:col-span-5 lg:order-2">{stickyPassPreview}</div>

            {/* Active Step Controls */}
            <div className="lg:col-span-7 lg:order-1 space-y-4">
              {step === 1 && (
                <div className="space-y-3 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4 sm:p-6">
                  <div>
                    <h2 className="text-lg font-extrabold text-white">
                      {ar ? "اختر نشاطك التجاري" : "Pick your business type"}
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {ar
                        ? "اضغط على أي قالب لنجهز لك الألوان والأختام والمكافأة فوراً."
                        : "Tap any template to pre-fill colors, stamps, and bilingual reward."}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {CURATED_TEMPLATES.map((tpl) => {
                      const isActive = templateId === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => selectTemplate(tpl)}
                          className={`flex min-h-[60px] items-center gap-2.5 rounded-2xl border p-2.5 text-start transition-all active:scale-[0.98] cursor-pointer ${
                            isActive
                              ? "border-emerald-400 bg-emerald-500/15 ring-1 ring-emerald-400/50"
                              : "border-zinc-800 bg-zinc-950/70 hover:border-zinc-700"
                          }`}
                        >
                          <span className="grid size-9 place-items-center rounded-xl bg-zinc-900 border border-zinc-800 shrink-0">
                            <EmojiIcon icon={tpl.pillIcon} size={22} />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-white truncate">
                              {ar ? tpl.labelAr : tpl.labelEn}
                            </div>
                            <div className="text-[10px] text-zinc-400 mt-0.5">
                              {tpl.targetStamps} {ar ? "أختام" : "stamps"}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="space-y-4 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4 sm:p-6">
                  <div>
                    <h2 className="text-lg font-extrabold text-white">
                      {ar ? "هوية نشاطك" : "Your shop identity"}
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {ar
                        ? "أدخل الاسم بالإنجليزي والعربي ليظهر بشكل صحيح لجميع عملائك."
                        : "Enter both English and Arabic names so every customer sees your brand clearly."}
                    </p>
                  </div>

                  {/* Both EN & AR Business Names always shown together */}
                  <div className="space-y-1.5">
                    <Label htmlFor="onb-name-en" className="text-xs font-semibold text-zinc-200">
                      Business Name (English)
                    </Label>
                    <Input
                      id="onb-name-en"
                      dir="ltr"
                      value={nameEn}
                      onChange={(e) => setNameEn(e.target.value)}
                      placeholder="e.g. Calm Corner Cafe"
                      className="h-12 rounded-xl bg-zinc-950 border-zinc-700 text-white"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="onb-name-ar" className="text-xs font-semibold text-zinc-200">
                      اسم النشاط (بالعربي)
                    </Label>
                    <Input
                      id="onb-name-ar"
                      dir="rtl"
                      value={nameAr}
                      onChange={(e) => setNameAr(e.target.value)}
                      placeholder="مثال: مقهى الركن الهادئ"
                      className="h-12 rounded-xl bg-zinc-950 border-zinc-700 text-white text-right"
                    />
                  </div>

                  {/* Optional Logo Upload */}
                  <div className="space-y-2 pt-1">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "شعار النشاط (اختياري)" : "Logo (Optional)"}
                    </Label>
                    <div className="flex items-center gap-3">
                      {logoUrl ? (
                        <img
                          src={logoUrl}
                          alt=""
                          className="size-12 rounded-xl object-cover border border-zinc-700 bg-zinc-950 shrink-0"
                        />
                      ) : (
                        <div className="grid size-12 place-items-center rounded-xl border border-dashed border-zinc-700 bg-zinc-950 shrink-0">
                          <EmojiIcon icon={stampIcon} size={24} />
                        </div>
                      )}
                      <label className="inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-zinc-700 bg-zinc-950 px-4 text-xs font-semibold text-white cursor-pointer hover:bg-zinc-800">
                        <ImagePlus className="size-4 text-emerald-400" />
                        <span>{ar ? "اختر صورة الشعار" : "Upload Logo"}</span>
                        <input
                          type="file"
                          accept="image/*"
                          className="sr-only"
                          onChange={(e) => handleLogoSelect(e.target.files?.[0])}
                        />
                      </label>
                      {logoUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            setLogoUrl(null);
                            setLogoFile(null);
                          }}
                          className="inline-flex min-h-[44px] items-center gap-1 rounded-xl px-2.5 text-xs text-rose-400 hover:bg-rose-500/10 cursor-pointer"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {step === 3 && (
                <div className="space-y-4 rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4 sm:p-6">
                  <div>
                    <h2 className="text-lg font-extrabold text-white">
                      {ar ? "الأختام والمكافأة" : "Stamps & Reward"}
                    </h2>
                    <p className="text-xs text-zinc-400 mt-0.5">
                      {ar
                        ? "حدد عدد الزيارات وشكل الختم والمكافأة."
                        : "Pick stamp count, icon style, final stamp, and your reward."}
                    </p>
                  </div>

                  {/* Target Stamps 5-10 */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "عدد الأختام المطلوبة" : "Target Stamps"}
                    </Label>
                    <div className="grid grid-cols-6 gap-1.5">
                      {STAMP_COUNTS.map((cnt) => (
                        <button
                          key={cnt}
                          type="button"
                          onClick={() => setTargetStamps(cnt)}
                          className={`min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer ${
                            targetStamps === cnt
                              ? "bg-emerald-500 text-zinc-950"
                              : "bg-zinc-950 border border-zinc-800 text-zinc-200"
                          }`}
                        >
                          {cnt}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Apple/WhatsApp-Style Stamp Icon Picker */}
                  <div className="space-y-1.5">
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
                            onClick={() => setStampIcon(item.emoji)}
                            aria-label={ar ? item.labelAr : item.labelEn}
                            className={`flex aspect-square min-h-[44px] items-center justify-center rounded-xl border transition-all active:scale-95 cursor-pointer ${
                              selected
                                ? "border-emerald-400 bg-emerald-500/15 ring-2 ring-emerald-400/50"
                                : "border-zinc-800 bg-zinc-950 hover:border-zinc-700"
                            }`}
                          >
                            <EmojiIcon icon={item.key} size={26} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Final Stamp Selector */}
                  <div className="space-y-1.5">
                    <Label className="text-xs font-semibold text-zinc-200">
                      {ar ? "الختم الأخير (المكافأة)" : "Final Stamp"}
                    </Label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => setFinalStampIcon(null)}
                        className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold cursor-pointer ${
                          finalStampIcon === null
                            ? "border-amber-400 bg-amber-500/15 text-amber-200 ring-1 ring-amber-400/50"
                            : "border-zinc-800 bg-zinc-950 text-zinc-300"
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
                            onClick={() => setFinalStampIcon(item.key)}
                            aria-label={ar ? item.labelAr : item.labelEn}
                            className={`flex size-11 items-center justify-center rounded-xl border cursor-pointer ${
                              selected
                                ? "border-amber-400 bg-amber-500/15 ring-2 ring-amber-400/50"
                                : "border-zinc-800 bg-zinc-950 hover:border-zinc-700"
                            }`}
                          >
                            <EmojiIcon icon={item.key} size={24} />
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 1-Tap Bilingual Reward Presets */}
                  <div className="space-y-1.5 pt-1">
                    <Label className="text-xs font-semibold text-zinc-200 flex items-center gap-1.5">
                      <Sparkles className="size-3.5 text-emerald-400" />
                      <span>{ar ? "اختيارات سريعة (عربي + إنجليزي)" : "1-Tap Reward Presets"}</span>
                    </Label>
                    <div className="flex flex-wrap gap-1.5">
                      {BILINGUAL_REWARD_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => {
                            setRewardEn(preset.en);
                            setRewardAr(preset.ar);
                          }}
                          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-zinc-700 bg-zinc-950 px-3 text-xs font-medium text-zinc-100 hover:bg-zinc-800 cursor-pointer"
                        >
                          <EmojiIcon icon={preset.iconKey} size={16} />
                          <span>{ar ? preset.ar : preset.en}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Both EN & AR Reward Titles */}
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="onb-reward-en" className="text-xs font-semibold text-zinc-200">
                        Reward Title (EN)
                      </Label>
                      <Input
                        id="onb-reward-en"
                        dir="ltr"
                        value={rewardEn}
                        onChange={(e) => setRewardEn(e.target.value)}
                        placeholder="Free Drink"
                        className="h-11 rounded-xl bg-zinc-950 border-zinc-700 text-white"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="onb-reward-ar" className="text-xs font-semibold text-zinc-200">
                        عنوان المكافأة (AR)
                      </Label>
                      <Input
                        id="onb-reward-ar"
                        dir="rtl"
                        value={rewardAr}
                        onChange={(e) => setRewardAr(e.target.value)}
                        placeholder="مشروب مجاني"
                        className="h-11 rounded-xl bg-zinc-950 border-zinc-700 text-white text-right"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* Step 4: Go Live */
          <div className="mx-auto w-full max-w-xl space-y-4">
            <div className="rounded-3xl border border-zinc-800 bg-zinc-900/90 p-5 sm:p-6 text-center space-y-4">
              <div className="mx-auto grid size-12 place-items-center rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
                <CheckCircle2 className="size-7" />
              </div>
              <div>
                <h2 className="text-xl font-extrabold text-white">
                  {ar ? "بطاقتك جاهزة للانطلاق" : "Your card is ready to go live"}
                </h2>
                <p className="text-xs text-zinc-400 mt-1">
                  {ar
                    ? "هذا باركود الطاولة الدائم. لا يتغير أبداً عند تعديل الألوان أو المكافأة."
                    : "This Counter QR is permanent and never changes when you update your card."}
                </p>
              </div>

              <div className="inline-block rounded-2xl bg-white p-3 shadow-lg">
                <LocalQrCode text={joinUrl} size={180} onReady={setQrCanvas} />
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2">
                <span dir="ltr" className="truncate font-mono text-xs text-zinc-300">
                  {joinUrl}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(joinUrl);
                    toast.success(ar ? "تم نسخ الرابط" : "Link copied");
                  }}
                  className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold text-emerald-400 cursor-pointer"
                >
                  <Copy className="size-3.5" />
                  <span>{ar ? "نسخ" : "Copy"}</span>
                </button>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    downloadQrCanvas(qrCanvas, `${slug || "pointpass"}-counter-qr.png`);
                    toast.success(ar ? "تم حفظ الصورة" : "PNG saved");
                  }}
                  className="min-h-[44px] rounded-xl border-zinc-700 bg-zinc-950 text-xs font-semibold text-white"
                >
                  <Download className="size-4 me-1 text-emerald-400 shrink-0" />
                  <span className="truncate">{ar ? "حفظ PNG" : "Save PNG"}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => window.print()}
                  className="min-h-[44px] rounded-xl border-zinc-700 bg-zinc-950 text-xs font-semibold text-white"
                >
                  <Printer className="size-4 me-1 text-zinc-300 shrink-0" />
                  <span className="truncate">{ar ? "طباعة" : "Print"}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  asChild
                  className="min-h-[44px] rounded-xl border-zinc-700 bg-zinc-950 text-xs font-semibold text-white"
                >
                  <a href={whatsappUrl} target="_blank" rel="noopener noreferrer">
                    <Share2 className="size-4 me-1 text-emerald-400 shrink-0" />
                    <span className="truncate">{ar ? "واتساب" : "WhatsApp"}</span>
                  </a>
                </Button>
              </div>

              <Button
                type="button"
                asChild
                className="min-h-[48px] w-full rounded-xl bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-white text-xs font-bold"
              >
                <a href={joinUrl} target="_blank" rel="noopener noreferrer">
                  <Smartphone className="size-4 me-2 text-emerald-400" />
                  <span>{ar ? "جرّب البطاقة على جوالك" : "Try Card on My Phone"}</span>
                  <ExternalLink className="size-3.5 ms-2 text-zinc-400" />
                </a>
              </Button>
            </div>

            {/* Optional Skippable Cashier PIN */}
            <div className="rounded-3xl border border-zinc-800 bg-zinc-900/75 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="size-4 text-emerald-400" />
                  <span className="text-xs font-bold text-white">
                    {ar ? "رمز الكاشير (اختياري)" : "Set Cashier PIN (Optional)"}
                  </span>
                </div>
                {pinSaved && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-400">
                    <Check className="size-3.5" />
                    {ar ? "تم الحفظ" : "Saved"}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-zinc-400">
                {ar
                  ? "رمز من 4 أرقام يفتحه الموظف على شاشة المسح. يمكنك تخطيه وتعديله لاحقاً."
                  : "4-digit PIN for staff to unlock the scanner. You can skip and set it later."}
              </p>
              <div className="flex items-center gap-2">
                <Input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  dir="ltr"
                  value={cashierPin}
                  onChange={(e) => {
                    setPinSaved(false);
                    setCashierPin(e.target.value.replace(/\D/g, "").slice(0, 4));
                  }}
                  placeholder="1234"
                  className="h-11 w-28 text-center font-mono text-base tracking-[0.35em] bg-zinc-950 border-zinc-700 text-white"
                />
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingPin || cashierPin.length !== 4}
                  onClick={() => void saveOptionalCashierPin()}
                  className="h-11 rounded-xl border-zinc-700 bg-zinc-950 text-xs font-semibold text-white"
                >
                  {savingPin ? <Loader2 className="size-4 animate-spin" /> : ar ? "حفظ الرمز" : "Save PIN"}
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* Fixed Thumb-Zone Bottom Bar (Back / Next) */}
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800 bg-zinc-950/95 backdrop-blur-md px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          <div className="mx-auto max-w-4xl flex items-center gap-2.5">
            {step > 1 && (
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setStep((prev) => (prev > 1 ? ((prev - 1) as WizardStep) : 1))}
                className="min-h-[48px] px-4 rounded-xl border-zinc-700 bg-zinc-900 text-zinc-200 font-semibold"
              >
                <BackArrow className="size-4 me-1.5" />
                <span>{ar ? "رجوع" : "Back"}</span>
              </Button>
            )}

            {step === 1 && (
              <Button
                type="button"
                onClick={() => setStep(2)}
                className="min-h-[48px] flex-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm"
              >
                <span>{ar ? "التالي: اسم النشاط" : "Next: Identity"}</span>
                <NextArrow className="size-4 ms-2" />
              </Button>
            )}

            {step === 2 && (
              <Button
                type="button"
                onClick={() => {
                  if (!nameEn.trim() && !nameAr.trim()) {
                    toast.error(
                      ar ? "أدخل اسم نشاطك للمتابعة" : "Please enter your business name to continue",
                    );
                    return;
                  }
                  setStep(3);
                }}
                className="min-h-[48px] flex-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm"
              >
                <span>{ar ? "التالي: الأختام والمكافأة" : "Next: Stamps & Reward"}</span>
                <NextArrow className="size-4 ms-2" />
              </Button>
            )}

            {step === 3 && (
              <Button
                type="button"
                disabled={saving}
                onClick={() => void saveProgramAndAdvanceToLaunch()}
                className="min-h-[48px] flex-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm"
              >
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <>
                    <span>{ar ? "التالي: إطلاق البطاقة" : "Next: Go Live"}</span>
                    <NextArrow className="size-4 ms-2" />
                  </>
                )}
              </Button>
            )}

            {step === 4 && (
              <Button
                type="button"
                disabled={saving}
                onClick={() => void completeOnboarding()}
                className="min-h-[48px] flex-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-sm"
              >
                {saving ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <>
                    <span>{ar ? "الذهاب إلى لوحة التحكم" : "Go to Dashboard"}</span>
                    <NextArrow className="size-4 ms-2" />
                  </>
                )}
              </Button>
            )}
          </div>
        </div>
      </div>
    </OnboardingLayout>
  );
}
