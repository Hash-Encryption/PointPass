import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Minus, Plus } from "lucide-react";
import { clampTargetStamps, MAX_TARGET_STAMPS, MIN_TARGET_STAMPS } from "@/lib/wallet-tier";

const ROW_ONE = [1, 2, 3, 4, 5];
const ROW_TWO = [6, 7, 8, 9, 10];
const QUICK_JUMPS = [12, 15, 20, 25, 30];

export interface TargetStampsPickerProps {
  value: number;
  onChange: (next: number) => void;
  ar: boolean;
  variant?: "dark" | "surface" | undefined;
}

export function TargetStampsPicker({
  value,
  onChange,
  ar,
  variant = "dark",
}: TargetStampsPickerProps) {
  const safeVal = clampTargetStamps(value, 8);
  const [expanded, setExpanded] = useState(safeVal > 10);

  useEffect(() => {
    if (safeVal > 10) setExpanded(true);
  }, [safeVal]);

  const isDark = variant === "dark";
  const idleClass = isDark
    ? "bg-zinc-900 border border-zinc-800 text-zinc-200 hover:border-zinc-700"
    : "bg-background border border-border text-foreground hover:border-border/80";
  const activeClass = isDark
    ? "bg-emerald-500 text-zinc-950 font-black shadow-xs border border-emerald-400"
    : "bg-primary text-primary-foreground font-black shadow-xs border border-primary";
  const panelClass = isDark
    ? "rounded-2xl border border-zinc-800 bg-zinc-950/80 p-3 space-y-3"
    : "rounded-2xl border border-border bg-muted/40 p-3 space-y-3";

  function commit(next: number) {
    const clamped = clampTargetStamps(next, safeVal);
    if (clamped !== safeVal) onChange(clamped);
  }

  return (
    <div className="space-y-2" dir={ar ? "rtl" : "ltr"}>
      {/* Default 2 neat rows of 5 pills (1-10) */}
      <div className="space-y-1.5">
        <div className="grid grid-cols-5 gap-1.5">
          {ROW_ONE.map((cnt) => (
            <button
              key={cnt}
              type="button"
              onClick={() => commit(cnt)}
              className={`min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer tabular-nums ${
                safeVal === cnt ? activeClass : idleClass
              }`}
            >
              {cnt}
            </button>
          ))}
        </div>
        <div className="grid grid-cols-5 gap-1.5">
          {ROW_TWO.map((cnt) => (
            <button
              key={cnt}
              type="button"
              onClick={() => commit(cnt)}
              className={`min-h-[44px] rounded-xl text-sm font-bold transition-all cursor-pointer tabular-nums ${
                safeVal === cnt ? activeClass : idleClass
              }`}
            >
              {cnt}
            </button>
          ))}
        </div>
      </div>

      {/* Compact 11-30 Toggle Pill */}
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className={`flex min-h-[44px] w-full items-center justify-between rounded-xl px-3.5 text-xs font-semibold transition-all cursor-pointer ${
          safeVal > 10 ? activeClass : idleClass
        }`}
      >
        <span>
          {safeVal > 10
            ? ar
              ? `عدد الأختام: ${safeVal}`
              : `${safeVal} stamps selected`
            : ar
              ? "المزيد (11 إلى 30)"
              : "More (11-30)"}
        </span>
        {expanded ? <ChevronUp className="size-4 shrink-0" /> : <ChevronDown className="size-4 shrink-0" />}
      </button>

      {/* Expanded Stepper + Range Slider + Quick Jumps */}
      {expanded && (
        <div className={panelClass}>
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-label={ar ? "إنقاص العدد" : "Decrease stamps"}
              disabled={safeVal <= MIN_TARGET_STAMPS}
              onClick={() => commit(safeVal - 1)}
              className={`grid size-11 shrink-0 place-items-center rounded-xl transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${idleClass}`}
            >
              <Minus className="size-4" />
            </button>

            <input
              type="number"
              inputMode="numeric"
              min={MIN_TARGET_STAMPS}
              max={MAX_TARGET_STAMPS}
              aria-label={ar ? "عدد الأختام" : "Target stamps"}
              value={safeVal}
              onChange={(e) => {
                const parsed = Number(e.target.value);
                if (Number.isFinite(parsed)) commit(parsed);
              }}
              dir="ltr"
              className={`h-11 w-24 rounded-xl border text-center text-base font-extrabold tabular-nums focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
                isDark
                  ? "border-zinc-700 bg-zinc-900 text-white"
                  : "border-border bg-background text-foreground"
              }`}
            />

            <button
              type="button"
              aria-label={ar ? "زيادة العدد" : "Increase stamps"}
              disabled={safeVal >= MAX_TARGET_STAMPS}
              onClick={() => commit(safeVal + 1)}
              className={`grid size-11 shrink-0 place-items-center rounded-xl transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${idleClass}`}
            >
              <Plus className="size-4" />
            </button>
          </div>

          <div className="space-y-1">
            <input
              type="range"
              min={MIN_TARGET_STAMPS}
              max={MAX_TARGET_STAMPS}
              step={1}
              value={safeVal}
              onChange={(e) => commit(Number(e.target.value))}
              aria-label={ar ? "شريط اختيار عدد الأختام" : "Target stamps slider"}
              className="w-full h-2 rounded-lg appearance-none cursor-pointer accent-emerald-500 bg-zinc-800/70"
            />
            <div className="flex justify-between text-[10px] font-mono opacity-65" dir="ltr">
              <span>1</span>
              <span>10</span>
              <span>20</span>
              <span>30</span>
            </div>
          </div>

          <div className="grid grid-cols-5 gap-1.5">
            {QUICK_JUMPS.map((cnt) => (
              <button
                key={cnt}
                type="button"
                onClick={() => commit(cnt)}
                className={`min-h-[44px] rounded-xl text-xs font-bold transition-all cursor-pointer tabular-nums ${
                  safeVal === cnt ? activeClass : idleClass
                }`}
              >
                {cnt}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
