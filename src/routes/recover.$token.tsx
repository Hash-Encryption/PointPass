import { createFileRoute } from "@tanstack/react-router";
import { Apple, CheckCircle2, Gift, Globe, ShieldAlert, Smartphone } from "lucide-react";
import { resolveBilingualText, useLocale } from "@/lib/i18n";
import { redeemPassRecoveryToken } from "@/lib/wallet.functions";
import { LocalQrCode } from "@/components/LocalQrCode";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/recover/$token")({
  head: () => ({
    meta: [
      { title: "Recover Loyalty Pass | PointPass" },
      { name: "robots", content: "noindex, nofollow" },
      { property: "og:title", content: "PointPass Loyalty Card Recovery" },
      {
        property: "og:description",
        content:
          "Open your private link to re-add your loyalty card to Apple Wallet or Google Wallet.",
      },
    ],
  }),
  loader: async ({ params }) => {
    try {
      return await redeemPassRecoveryToken({ data: { token: params.token } });
    } catch {
      return { ok: false as const, error: "Recovery link is invalid or expired" };
    }
  },
  component: RecoverPassPage,
});

function RecoverPassPage() {
  const data = Route.useLoaderData();
  const { locale, toggle } = useLocale();
  const ar = locale === "ar";

  if (!data || !data.ok) {
    return (
      <div
        dir={ar ? "rtl" : "ltr"}
        className="flex min-h-screen flex-col items-center justify-center bg-[#09090b] px-4 py-10 text-zinc-100"
      >
        <div className="w-full max-w-md rounded-3xl border border-amber-500/30 bg-zinc-900/95 p-6 text-center shadow-2xl">
          <div className="mx-auto mb-4 grid size-12 place-items-center rounded-2xl bg-amber-500/15 text-amber-400">
            <ShieldAlert className="size-6" />
          </div>
          <h1 className="text-lg font-bold text-white">
            {ar ? "انتهت صلاحية رابط الاستعادة" : "Recovery link expired"}
          </h1>
          <p className="mt-2 text-sm text-zinc-300">
            {ar
              ? "روابط استعادة البطاقة صالحة لمدة 15 دقيقة فقط لحماية رصيدك. اطلب من الكاشير أو المتجر إرسال رابط جديد."
              : "Private pass recovery links expire after 15 minutes to protect your balance. Ask the cashier or store to generate a new link."}
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={toggle}
            className="mt-5 border-zinc-700 bg-zinc-950 text-zinc-200 hover:bg-zinc-800"
          >
            <Globe className="size-4" />
            {ar ? "English" : "العربية"}
          </Button>
        </div>
      </div>
    );
  }

  const storeName = resolveBilingualText(data.businessNameEn, data.businessNameAr, locale);
  const offerTitle = resolveBilingualText(data.offerTitleEn, data.offerTitleAr, locale);
  const brandHex = data.brandColor || "#059669";

  return (
    <div
      dir={ar ? "rtl" : "ltr"}
      className="flex min-h-screen flex-col items-center justify-center bg-[#09090b] px-4 py-8 text-zinc-100"
    >
      <div className="w-full max-w-md space-y-4">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
            <CheckCircle2 className="size-3.5" />
            {ar ? "استعادة بطاقتك الشخصية" : "Private Pass Recovery"}
          </span>
          <button
            type="button"
            onClick={toggle}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-zinc-700 bg-zinc-900 px-3 py-1 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
          >
            <Globe className="size-3.5" />
            {ar ? "EN" : "العربية"}
          </button>
        </div>

        <div
          className="rounded-3xl border border-white/15 p-6 text-white shadow-2xl"
          style={{ backgroundColor: brandHex }}
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-white/80">
                {ar ? "بطاقة الولاء" : "Loyalty Card"}
              </p>
              <h1 className="text-xl font-extrabold">{storeName}</h1>
            </div>
            <div className="rounded-2xl bg-black/25 px-3 py-1.5 text-end">
              <p className="text-[10px] uppercase tracking-wider text-white/75">
                {ar ? "الأختام" : "STAMPS"}
              </p>
              <p dir="ltr" className="font-mono text-lg font-black">
                {data.stamps} / {data.targetStamps}
              </p>
            </div>
          </div>

          {data.unlockedRewardsCount > 0 && (
            <div className="mt-4 flex items-center gap-2 rounded-2xl bg-black/30 px-3.5 py-2.5 text-sm font-bold text-amber-200">
              <Gift className="size-4 shrink-0" />
              <span>
                {ar
                  ? `لديك ${data.unlockedRewardsCount} مكافأة جاهزة للاستبدال`
                  : `You have ${data.unlockedRewardsCount} reward ready to redeem`}
              </span>
            </div>
          )}

          {offerTitle && (
            <p className="mt-3 text-xs font-medium text-white/90">
              {ar ? `المكافأة: ${offerTitle}` : `Reward: ${offerTitle}`}
            </p>
          )}

          <div className="mt-5 flex flex-col items-center rounded-2xl bg-white p-4 text-zinc-900">
            <LocalQrCode text={data.passSerial} size={156} />
            <p dir="ltr" className="mt-2 font-mono text-sm font-extrabold tracking-wider">
              {data.passSerial}
            </p>
          </div>
        </div>

        <div className="rounded-3xl border border-zinc-800 bg-zinc-900/90 p-5 space-y-3">
          {data.appleUrl ? (
            <>
              <a
                href={data.appleUrl}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-white px-4 py-3 text-sm font-bold text-zinc-950 transition hover:bg-zinc-200"
              >
                <Apple className="size-5" />
                <span>{ar ? "إضافة إلى Apple Wallet" : "Add to Apple Wallet"}</span>
              </a>
              <a
                href={data.googleUrl || data.appleUrl}
                className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-950 px-4 py-3 text-sm font-bold text-white transition hover:bg-zinc-800"
              >
                <Smartphone className="size-5 text-emerald-400" />
                <span>{ar ? "حفظ في Google Wallet" : "Save to Google Wallet"}</span>
              </a>
            </>
          ) : (
            <p className="text-center text-xs text-zinc-300">
              {ar
                ? "اعرض رمز QR أعلاه للكاشير مباشرة لاحتساب أختامك أو استبدال مكافأتك."
                : "Show the QR code above to the cashier to collect stamps or redeem your reward."}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
