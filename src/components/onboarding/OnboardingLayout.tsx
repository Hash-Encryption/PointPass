import { ReactNode } from "react";
import { useLocale } from "@/lib/i18n";
import { Globe, LogOut, CheckCircle2, LayoutGrid, Store, Stamp, Rocket } from "lucide-react";
import { supabase } from "@/lib/supabase";

export type OnboardingStepKey =
  | "industry"
  | "identity"
  | "stamps"
  | "launch"
  | "business"
  | "loyalty"
  | "reward"
  | "plan"
  | "location";

interface OnboardingLayoutProps {
  currentStep: OnboardingStepKey;
  children: ReactNode;
  title?: string | undefined;
  subtitle?: string | undefined;
}

export function OnboardingLayout({
  currentStep,
  children,
  title,
  subtitle,
}: OnboardingLayoutProps) {
  const { locale, toggle } = useLocale();
  const ar = locale === "ar";

  const steps: Array<{
    key: "industry" | "identity" | "stamps" | "launch";
    num: number;
    label: string;
    icon: typeof Store;
  }> = [
    { key: "industry", num: 1, label: ar ? "النشاط" : "Industry", icon: LayoutGrid },
    { key: "identity", num: 2, label: ar ? "الهوية" : "Identity", icon: Store },
    { key: "stamps", num: 3, label: ar ? "الأختام والمكافأة" : "Stamps & Reward", icon: Stamp },
    { key: "launch", num: 4, label: ar ? "الإطلاق" : "Go Live", icon: Rocket },
  ];

  const normalizedKey =
    currentStep === "business"
      ? "identity"
      : currentStep === "loyalty" || currentStep === "reward" || currentStep === "plan"
        ? "stamps"
        : currentStep === "location"
          ? "launch"
          : currentStep;

  const currentIdx = Math.max(
    0,
    steps.findIndex((s) => s.key === normalizedKey),
  );
  const progressPercent = ((currentIdx + 1) / steps.length) * 100;

  return (
    <div
      className="min-h-[100dvh] bg-[#09090b] text-zinc-100 flex flex-col selection:bg-emerald-500/30 selection:text-emerald-300"
      dir={ar ? "rtl" : "ltr"}
    >
      {/* Slim Mobile-First Top Header */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-zinc-950/95 backdrop-blur-md px-3 sm:px-6">
        <div className="mx-auto max-w-4xl flex h-[54px] items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <img
              src="/logo-mark.png"
              alt="PointPass"
              className="size-8 shrink-0 rounded-xl object-cover ring-1 ring-white/15 shadow-xs"
            />
            <div className="min-w-0">
              <span className="font-extrabold text-sm sm:text-base leading-none text-white tracking-tight block">
                PointPass<span className="text-emerald-400">.</span>
              </span>
              <span className="text-[10px] text-zinc-400 font-medium">
                {ar ? `الخطوة ${currentIdx + 1} من 4` : `Step ${currentIdx + 1} of 4`}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggle}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-3 text-xs font-semibold text-zinc-200 hover:text-white hover:border-zinc-700 transition-colors cursor-pointer"
            >
              <Globe className="size-3.5 text-emerald-400" />
              <span>{ar ? "EN" : "عربي"}</span>
            </button>

            <button
              type="button"
              onClick={() => supabase.auth.signOut()}
              aria-label={ar ? "تسجيل الخروج" : "Sign out"}
              className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-full border border-zinc-800 bg-zinc-900 px-2.5 text-xs text-zinc-400 hover:text-rose-400 transition-colors cursor-pointer"
            >
              <LogOut className="size-3.5" />
              <span className="hidden sm:inline ms-1.5">{ar ? "خروج" : "Sign out"}</span>
            </button>
          </div>
        </div>

        {/* Clean Progress Bar */}
        <div className="mx-auto max-w-4xl pb-2.5">
          <div className="hidden sm:flex items-center justify-between gap-2 mb-2">
            {steps.map((step, idx) => {
              const isPast = idx < currentIdx;
              const isCurrent = idx === currentIdx;
              const Icon = step.icon;
              return (
                <div key={step.key} className="flex items-center gap-2 flex-1 last:flex-none">
                  <div
                    className={`flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg border transition-all ${
                      isCurrent
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                        : isPast
                          ? "bg-zinc-900 border-emerald-500/30 text-emerald-400/90"
                          : "bg-zinc-900/40 border-zinc-800 text-zinc-500"
                    }`}
                  >
                    {isPast ? (
                      <CheckCircle2 className="size-3.5 text-emerald-400 shrink-0" />
                    ) : (
                      <Icon className="size-3.5 shrink-0" />
                    )}
                    <span className="whitespace-nowrap">{step.label}</span>
                  </div>
                  {idx < steps.length - 1 && (
                    <div
                      className={`h-0.5 flex-1 rounded-full ${
                        isPast ? "bg-emerald-500/40" : "bg-zinc-800"
                      }`}
                    />
                  )}
                </div>
              );
            })}
          </div>
          <div className="sm:hidden h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
            <div
              className="h-full rounded-full bg-emerald-500 transition-all duration-300"
              style={{ width: `${progressPercent}%` }}
            />
          </div>
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 w-full mx-auto max-w-4xl px-3 sm:px-6 py-3 sm:py-6 flex flex-col">
        {title && (
          <div className="text-center mb-4 space-y-1">
            <h1 className="text-xl sm:text-2xl font-extrabold tracking-tight text-white">
              {title}
            </h1>
            {subtitle && (
              <p className="text-xs sm:text-sm text-zinc-400 max-w-lg mx-auto">{subtitle}</p>
            )}
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
