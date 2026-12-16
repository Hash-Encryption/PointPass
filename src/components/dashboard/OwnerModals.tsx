import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/lib/supabase";
import { issuePassRecoveryLink } from "@/lib/wallet.functions";
import { LocalQrCode } from "@/components/LocalQrCode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertTriangle,
  Check,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  UserCheck,
  UserPlus,
} from "lucide-react";

type StaffRow = {
  id: string;
  code: string | null;
  name_ar: string;
  name_en: string;
  email: string | null;
  role: string;
  status: string;
  updated_at?: string | null;
};

type BranchRow = {
  id: string;
  name_ar: string;
  name_en: string;
  status: string;
};

function generatePin(): string {
  return String(Math.floor(1000 + Math.random() * 9000));
}

export function CashiersPinModal({
  open,
  onOpenChange,
  businessId,
  businessSlug,
  businessName,
  ar,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  businessId: string;
  businessSlug: string;
  businessName: string;
  ar: boolean;
}) {
  const [name, setName] = useState("");
  const [pin, setPin] = useState(() => generatePin());
  const [selectedBranchId, setSelectedBranchId] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [revealedPins, setRevealedPins] = useState<Record<string, string>>({});
  const [showPinMap, setShowPinMap] = useState<Record<string, boolean>>({});
  const [resettingId, setResettingId] = useState<string | null>(null);

  const scannerUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/scan?slug=${encodeURIComponent(businessSlug)}`
      : `https://pointpass.pages.dev/scan?slug=${encodeURIComponent(businessSlug)}`;

  const staffQuery = useQuery({
    queryKey: ["cashiers-modal-list", businessId],
    enabled: open && Boolean(businessId),
    queryFn: async () => {
      const [staffRes, branchRes] = await Promise.all([
        supabase
          .from("staff_members")
          .select("id,code,name_ar,name_en,email,role,status,updated_at")
          .eq("business_id", businessId)
          .order("created_at", { ascending: false }),
        supabase
          .from("branches")
          .select("id,name_ar,name_en,status")
          .eq("business_id", businessId)
          .eq("status", "active")
          .order("created_at", { ascending: true }),
      ]);
      return {
        staff: (staffRes.data ?? []) as StaffRow[],
        branches: (branchRes.data ?? []) as BranchRow[],
      };
    },
  });

  const branches = staffQuery.data?.branches ?? [];
  const staffList = staffQuery.data?.staff ?? [];

  useEffect(() => {
    if (!selectedBranchId && branches.length > 0) {
      setSelectedBranchId(branches[0]!.id);
    }
  }, [branches, selectedBranchId]);

  async function handleAddCashier(e: React.FormEvent) {
    e.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      toast.error(ar ? "أدخل اسم الكاشير" : "Enter cashier name");
      return;
    }
    if (!/^\d{4}$/.test(pin)) {
      toast.error(ar ? "رمز PIN يجب أن يكون 4 أرقام" : "PIN must be 4 digits");
      return;
    }
    setSaving(true);
    let targetBranch = selectedBranchId || branches[0]?.id;
    if (!targetBranch) {
      const { data: createdBranchId, error: branchErr } = await supabase.rpc(
        "operations_upsert_branch",
        {
          _business_id: businessId,
          _branch_id: null,
          _code: "main",
          _name_ar: "الفرع الرئيسي",
          _name_en: "Main Branch",
          _address_ar: null,
          _address_en: null,
          _status: "active",
        },
      );
      if (branchErr || !createdBranchId) {
        setSaving(false);
        toast.error(
          branchErr?.message ||
            (ar ? "تعذر إنشاء الفرع الرئيسي تلقائياً" : "Could not auto-create default branch"),
        );
        return;
      }
      targetBranch = String(createdBranchId);
      setSelectedBranchId(targetBranch);
    }

    const { error } = await supabase.rpc("operations_save_team_member", {
      _business_id: businessId,
      _staff_id: null,
      _code: null,
      _name_ar: cleanName,
      _name_en: cleanName,
      _email: null,
      _role: "cashier",
      _status: "active",
      _pin: pin,
      _branch_ids: [targetBranch],
    });
    setSaving(false);

    if (error) {
      toast.error(error.message);
      return;
    }

    const refreshed = await staffQuery.refetch();
    const created = refreshed.data?.staff.find(
      (s) => s.name_en === cleanName || s.name_ar === cleanName,
    );
    if (created) {
      setRevealedPins((prev) => ({ ...prev, [created.id]: pin }));
      setShowPinMap((prev) => ({ ...prev, [created.id]: true }));
    }
    toast.success(
      ar ? `تمت إضافة الكاشير ${cleanName} برمز PIN: ${pin}` : `Added ${cleanName} (PIN: ${pin})`,
    );
    setName("");
    setPin(generatePin());
  }

  async function handleResetPin(member: StaffRow) {
    const nextPin = generatePin();
    setResettingId(member.id);
    const { error } = await supabase.rpc("operations_upsert_staff", {
      _business_id: businessId,
      _staff_id: member.id,
      _code: member.code,
      _name_ar: member.name_ar,
      _name_en: member.name_en,
      _email: member.email,
      _role: member.role,
      _status: member.status,
      _pin: nextPin,
    });
    setResettingId(null);

    if (error) {
      toast.error(error.message);
      return;
    }
    setRevealedPins((prev) => ({ ...prev, [member.id]: nextPin }));
    setShowPinMap((prev) => ({ ...prev, [member.id]: true }));
    toast.success(
      ar
        ? `تم تعيين رمز جديد لـ ${member.name_ar}: ${nextPin}`
        : `New PIN for ${member.name_en}: ${nextPin}`,
    );
  }

  async function handleToggleActive(member: StaffRow) {
    const nextStatus = member.status === "active" ? "inactive" : "active";
    const { error } = await supabase.rpc("operations_upsert_staff", {
      _business_id: businessId,
      _staff_id: member.id,
      _code: member.code,
      _name_ar: member.name_ar,
      _name_en: member.name_en,
      _email: member.email,
      _role: member.role,
      _status: nextStatus,
      _pin: null,
    });
    if (error) {
      toast.error(error.message);
      return;
    }
    toast.success(
      nextStatus === "active"
        ? ar
          ? "تم تفعيل الكاشير"
          : "Cashier activated"
        : ar
          ? "تم إيقاف الكاشير مؤقتاً"
          : "Cashier paused",
    );
    await staffQuery.refetch();
  }

  function copyScannerLink() {
    void navigator.clipboard?.writeText(scannerUrl);
    toast.success(ar ? "تم نسخ رابط شاشة الكاشير" : "Scanner link copied");
  }

  function shareScannerWhatsApp() {
    const msg = ar
      ? `رابط شاشة الكاشير لمتجر ${businessName}:\n${scannerUrl}\nمعرّف المتجر: ${businessSlug}`
      : `Cashier Scanner link for ${businessName}:\n${scannerUrl}\nStore slug: ${businessSlug}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank", "noopener,noreferrer");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dir={ar ? "rtl" : "ltr"}
        className="max-w-lg border-zinc-800 bg-zinc-950 text-zinc-100"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold text-white">
            <KeyRound className="size-4 text-emerald-400" />
            {ar ? "إدارة الكاشيرات ورموز PIN" : "Cashiers & PIN Access"}
          </DialogTitle>
          <DialogDescription className="text-xs text-zinc-400">
            {ar
              ? "أنشئ رمز دخول سريع من 4 أرقام للكاشير وشارك رابط الشاشة بدون مشاركة حساب المالك."
              : "Create a 4-digit cashier PIN in seconds and share the scanner link without owner credentials."}
          </DialogDescription>
        </DialogHeader>

        {/* Quick-Add Form */}
        <form
          onSubmit={handleAddCashier}
          className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3.5"
        >
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
            <div className="sm:col-span-6 space-y-1">
              <Label htmlFor="quick-cashier-name" className="text-xs text-zinc-300">
                {ar ? "اسم الكاشير" : "Cashier Name"}
              </Label>
              <Input
                id="quick-cashier-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={ar ? "مثال: أحمد" : "e.g. Ahmed"}
                className="h-10 border-zinc-700 bg-zinc-950 text-white"
              />
            </div>
            <div className="sm:col-span-6 space-y-1">
              <Label htmlFor="quick-cashier-pin" className="text-xs text-zinc-300">
                {ar ? "رمز PIN (4 أرقام)" : "4-digit PIN"}
              </Label>
              <div className="flex gap-1.5">
                <Input
                  id="quick-cashier-pin"
                  dir="ltr"
                  inputMode="numeric"
                  maxLength={4}
                  value={pin}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  className="h-10 border-zinc-700 bg-zinc-950 text-center font-mono text-base font-bold tracking-widest text-white"
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setPin(generatePin())}
                  title={ar ? "توليد تلقائي" : "Auto-generate"}
                  className="h-10 shrink-0 border-zinc-700 bg-zinc-900 px-2.5 text-xs text-zinc-200 hover:bg-zinc-800"
                >
                  <RefreshCw className="size-3.5" />
                </Button>
              </div>
            </div>
          </div>

          {branches.length > 1 && (
            <div className="space-y-1">
              <Label htmlFor="quick-cashier-branch" className="text-xs text-zinc-300">
                {ar ? "الفرع" : "Branch"}
              </Label>
              <select
                id="quick-cashier-branch"
                value={selectedBranchId}
                onChange={(e) => setSelectedBranchId(e.target.value)}
                className="h-10 w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 text-xs text-white"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {ar ? b.name_ar : b.name_en}
                  </option>
                ))}
              </select>
            </div>
          )}

          <Button
            type="submit"
            disabled={saving}
            className="h-10 w-full bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-500"
          >
            {saving ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              <>
                <UserPlus className="size-4 me-1.5" />
                {ar ? "إضافة كاشير" : "Add Cashier"}
              </>
            )}
          </Button>
        </form>

        {/* Share Scanner Link Bar */}
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={copyScannerLink}
            className="h-10 border-zinc-700 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
          >
            <Copy className="size-3.5 me-1.5 text-emerald-400" />
            {ar ? "نسخ رابط الشاشة" : "Copy Scanner Link"}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={shareScannerWhatsApp}
            className="h-10 border-emerald-500/30 bg-emerald-500/10 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20"
          >
            <MessageCircle className="size-3.5 me-1.5" />
            {ar ? "مشاركة عبر واتساب" : "Share via WhatsApp"}
          </Button>
        </div>

        {/* Compact Cashier List */}
        <div className="max-h-56 space-y-2 overflow-y-auto pe-1">
          {staffQuery.isLoading ? (
            <div className="flex justify-center py-6">
              <Loader2 className="size-5 animate-spin text-zinc-400" />
            </div>
          ) : staffList.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-800 py-5 text-center text-xs text-zinc-400">
              {ar
                ? "لا يوجد كاشيرات بعد. أضف أول كاشير أعلاه."
                : "No cashiers yet. Add your first cashier above."}
            </p>
          ) : (
            staffList.map((member) => {
              const knownPin = revealedPins[member.id];
              const isShown = Boolean(showPinMap[member.id] && knownPin);
              const isActive = member.status === "active";
              return (
                <div
                  key={member.id}
                  className="flex items-center justify-between gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-xs font-bold text-white">
                        {ar ? member.name_ar : member.name_en}
                      </span>
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                          isActive
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-zinc-800 text-zinc-400"
                        }`}
                      >
                        {isActive ? (ar ? "نشط" : "Active") : ar ? "متوقف" : "Paused"}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-400">
                      <span dir="ltr" className="font-mono font-bold text-zinc-200">
                        PIN: {isShown ? knownPin : "••••"}
                      </span>
                      {knownPin ? (
                        <button
                          type="button"
                          onClick={() =>
                            setShowPinMap((prev) => ({ ...prev, [member.id]: !prev[member.id] }))
                          }
                          className="text-zinc-400 hover:text-white"
                          title={isShown ? (ar ? "إخفاء" : "Hide") : ar ? "عرض" : "Reveal"}
                        >
                          {isShown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={resettingId === member.id}
                      onClick={() => handleResetPin(member)}
                      className="h-8 px-2 text-[11px] text-zinc-300 hover:bg-zinc-800 hover:text-white"
                    >
                      {resettingId === member.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <>
                          <RotateCcw className="size-3 me-1" />
                          {ar ? "تغيير PIN" : "Reset PIN"}
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={() => handleToggleActive(member)}
                      className="size-8 text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title={isActive ? (ar ? "إيقاف مؤقت" : "Pause") : ar ? "تفعيل" : "Activate"}
                    >
                      {isActive ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RecoverCustomerPassModal({
  open,
  onOpenChange,
  businessId,
  initialPassInstanceId,
  initialLabel,
  ar,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  businessId: string;
  initialPassInstanceId?: string | null | undefined;
  initialLabel?: string | null | undefined;
  ar: boolean;
}) {
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [result, setResult] = useState<{
    recoveryUrl: string;
    passSerial: string;
    customerPhone: string | null;
    stamps: number;
    expiresAt: string;
    businessName: string;
  } | null>(null);

  useEffect(() => {
    if (!open) {
      setResult(null);
      setQuery("");
      setCopied(false);
      return;
    }
    if (initialPassInstanceId) {
      void issueForTarget({ passInstanceId: initialPassInstanceId });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialPassInstanceId]);

  async function issueForTarget(opts: { passInstanceId?: string; query?: string }) {
    setLoading(true);
    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session?.access_token) {
        toast.error(ar ? "يرجى تسجيل الدخول مجدداً" : "Please sign in again");
        return;
      }

      const res = await issuePassRecoveryLink({
        data: {
          accessToken: session.access_token,
          businessId,
          ...(opts.passInstanceId ? { passInstanceId: opts.passInstanceId } : {}),
          ...(opts.query ? { query: opts.query } : {}),
        },
      });

      if (!res.ok) {
        toast.error(
          res.error || (ar ? "لم يتم العثور على بطاقة العميل" : "Customer pass not found"),
        );
        return;
      }

      const origin =
        typeof window !== "undefined" ? window.location.origin : "https://pointpass.pages.dev";
      setResult({
        recoveryUrl: `${origin}${res.recoveryPath}`,
        passSerial: res.passSerial,
        customerPhone: res.customerPhone,
        stamps: res.stamps,
        expiresAt: res.expiresAt,
        businessName: ar ? res.businessNameAr || res.businessNameEn : res.businessNameEn,
      });
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : ar
            ? "تعذر إصدار رابط الاستعادة"
            : "Failed to issue recovery link",
      );
    } finally {
      setLoading(false);
    }
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    void issueForTarget({ query: query.trim() });
  }

  function handleCopy() {
    if (!result) return;
    void navigator.clipboard?.writeText(result.recoveryUrl);
    setCopied(true);
    toast.success(ar ? "تم نسخ رابط الاستعادة الخاص" : "Private recovery link copied");
    setTimeout(() => setCopied(false), 2000);
  }

  function handleWhatsApp() {
    if (!result) return;
    const msg = ar
      ? `مرحباً! هذا رابطك الخاص لاستعادة بطاقة الولاء لدى ${result.businessName} (صالح لمدة 15 دقيقة):\n${result.recoveryUrl}`
      : `Hi! Here is your private link to re-add your ${result.businessName} loyalty card (expires in 15 min):\n${result.recoveryUrl}`;
    const phoneDigits = result.customerPhone ? result.customerPhone.replace(/\D/g, "") : "";
    const waUrl = phoneDigits
      ? `https://wa.me/${phoneDigits}?text=${encodeURIComponent(msg)}`
      : `https://wa.me/?text=${encodeURIComponent(msg)}`;
    window.open(waUrl, "_blank", "noopener,noreferrer");
  }

  const targetDisplay = result?.customerPhone || result?.passSerial || initialLabel || "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dir={ar ? "rtl" : "ltr"}
        className="max-w-md border-amber-500/35 bg-zinc-950 text-zinc-100"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base font-bold text-amber-300">
            <UserCheck className="size-4.5" />
            {ar ? "استعادة بطاقة عميل" : "Recover Customer Pass"}
          </DialogTitle>
          <DialogDescription className="text-xs text-zinc-400">
            {ar
              ? "ابحث برقم الجوال أو كود البطاقة (PP-XXXXX) لإصدار رابط استعادة خاص صالح لـ 15 دقيقة."
              : "Search by phone number or pass code (PP-XXXXX) to generate a private 15-minute recovery link."}
          </DialogDescription>
        </DialogHeader>

        {!initialPassInstanceId && (
          <form onSubmit={handleSearch} className="flex gap-2">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute start-3 top-3 size-4 text-zinc-400" />
              <Input
                dir="ltr"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="05XXXXXXXX / PP-XXXXX"
                className="h-10 border-zinc-700 bg-zinc-900 ps-9 font-mono text-sm text-white"
              />
            </div>
            <Button
              type="submit"
              disabled={loading || !query.trim()}
              className="h-10 bg-amber-500 px-4 text-xs font-bold text-zinc-950 hover:bg-amber-400"
            >
              {loading ? <Loader2 className="size-4 animate-spin" /> : ar ? "بحث" : "Find"}
            </Button>
          </form>
        )}

        {loading && initialPassInstanceId && (
          <div className="flex items-center justify-center py-8">
            <Loader2 className="size-6 animate-spin text-amber-400" />
          </div>
        )}

        {result && (
          <div className="space-y-3.5">
            {/* Explicit Amber Warning Banner */}
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" />
              <p className="leading-relaxed">
                {ar ? (
                  <>
                    بطاقة خاصة لـ{" "}
                    <span dir="ltr" className="font-mono font-bold">
                      {targetDisplay}
                    </span>{" "}
                    فقط. تنتهي خلال 15 دقيقة. <strong>لا تطبع هذا الرمز لستاند الكاشير.</strong>
                  </>
                ) : (
                  <>
                    Private pass for{" "}
                    <span dir="ltr" className="font-mono font-bold">
                      {targetDisplay}
                    </span>{" "}
                    only. Expires in 15 min. <strong>Do NOT print for your counter stand.</strong>
                  </>
                )}
              </p>
            </div>

            <div className="flex flex-col items-center rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
              <div className="rounded-xl bg-white p-2.5">
                <LocalQrCode text={result.recoveryUrl} size={160} />
              </div>
              <div className="mt-2.5 flex items-center gap-3 text-xs text-zinc-300">
                <span dir="ltr" className="font-mono font-bold text-white">
                  {result.passSerial}
                </span>
                <span>·</span>
                <span dir="ltr" className="font-mono text-emerald-400">
                  {result.stamps} {ar ? "ختم" : "stamps"}
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <Button
                type="button"
                variant="outline"
                onClick={handleCopy}
                className="h-10 border-zinc-700 bg-zinc-900 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
              >
                {copied ? (
                  <Check className="size-3.5 me-1.5 text-emerald-400" />
                ) : (
                  <Copy className="size-3.5 me-1.5" />
                )}
                {ar ? "نسخ الرابط الخاص" : "Copy Private Link"}
              </Button>
              <Button
                type="button"
                onClick={handleWhatsApp}
                className="h-10 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-500"
              >
                <MessageCircle className="size-3.5 me-1.5" />
                {ar ? "إرسال عبر واتساب" : "Share Private Link via WhatsApp"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
