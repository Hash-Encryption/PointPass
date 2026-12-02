# PointPass Competitor UX Blueprint (Punch-Card / Stamp Mode)

> **Scope:** Punch-card / stamp mode only. Benchmarks **Boomerangme**, **Loopy Loyalty**, and **Bonat** against PointPass's current codebase (`radiant-hawking`). Items behind a competitor login wall that are not publicly documented are marked `[Requires Logged-In Screenshot]`.

---

## 1. Onboarding & Card Studio Teardown

| Dimension | Boomerangme (`docs.boomerangme.cards`) | Loopy Loyalty (`loopyloyalty.com`) | PointPass (Current Codebase) |
| :--- | :--- | :--- | :--- |
| **Entry & Templates** | Pre-loaded industry templates or "From Scratch"; requires picking card type (`Stamp`, `Multipass`, `Cashback`, etc.) first | Minimal-friction stamp-only flow: choose stamp count, icons, colors, and reward copy directly (`[Requires Logged-In Screenshot]` for exact field count) | **4-step wizard** (`onboarding.tsx`): Step 1 (`BusinessSetupStep.tsx`) has **8 curated cards** (7 Saudi verticals + `Other`) + Store Name + Slug; Step 2 (`LoyaltySetupStep.tsx`) is Card Studio |
| **Live Wallet Preview Timing** | Shown during Card Creation (`Design` tab) alongside active/inactive stamp icon & color pickers | Shown inline while customizing stamp grid, logo, and reward text (`[Requires Logged-In Screenshot]` for exact toggle layout) | **Immediate in Step 2** (`LoyaltySetupStep.tsx` renders `PassPreview` live, pre-populated from Step 1's industry choice) |
| **Stamp Count Lock Warning** | Explicitly warns merchants: *"Choose the stamp count in Design; it cannot be changed after activation"* | Configurable during setup before publishing | `STAMP_COUNTS = [5, 6, 7, 8, 10]` in `LoyaltySetupStep.tsx` & `dashboard.tsx` without an activation-lock warning |
| **Earning Rule Clarity** | Requires defining the earning rule *next to* the reward (e.g., "1 stamp per visit / qualifying purchase") | Simple visit/purchase stamp accrual | `RewardSetupStep.tsx` configures reward text, but does not surface a short customer-facing earning rule line on the pass |
| **Post-Setup Distribution** | Dedicated Offline / Online distribution module + instant QR + `getpass/<id>` link | "Promote & Enrol": ready-to-print QR for counters, receipts, menus, and social links | `LaunchStep.tsx` + `OwnerOverview.tsx` provide `/join/{slug}` copy button and downloadable counter QR PNG |

### Key Gaps Found in PointPass Onboarding & Card Studio
1. **`dashboard.tsx` `STAMP_ICONS` drift:** `src/routes/dashboard.tsx` (`L36`) still hardcodes the old 7-icon array (`["⭐", "☕", "🍔", "🥐", "✂️", "🚗", "🎁"]`) instead of importing `STAMP_ICONS` from `src/lib/wallet-tier.ts` (which now has 12 icons including `🩺`, `🏋️`, `💆`, `💅`, `🛍️`).
2. **Pre-launch test prompt:** Boomerangme explicitly prompts merchants to *"test a full journey from one paid qualifying purchase through an earned reward and redemption"* before inviting customers; PointPass's `LaunchStep.tsx` can surface a quick "Test Scan" CTA to `/scan`.

---

## 2. Merchant Dashboard Hierarchy

### Competitor Benchmark
* **Boomerangme (`docs.boomerangme.cards/dashboard/dashboard.md`):**
  * **Top-right Period Switcher:** `Day | Month | Year | All Time | Custom Range` (defaults to `Month`).
  * **Above-the-fold KPIs:** `Visits` (Total visits, Repeat customers, Last Period comparison), `New members`, `Referrals`, and `Activity` / `Retention` / `Feedback Rating` breakdowns.
* **Loopy Loyalty (`loopyloyalty.com`):**
  * Focuses on 3 clear outcomes: **Signups**, **Stamps Issued**, **Rewards Redeemed**, and **Repeat Visits %** (`[Requires Logged-In Screenshot]` for exact card order).

### PointPass Current Baseline (`OwnerOverview.tsx` & `dashboard.tsx`)
* **Top 4 KPI Cards (`OwnerOverview.tsx` `L199-L315`):**
  1. `Active Wallet Passes` (`total_customers` + `+X new this month`)
  2. `Stamps Issued` (`earns` + `total actions`)
  3. `Rewards Redeemed` (`redemptions` + `% redemption rate`)
  4. `Program Status` (`Free` / `Pro` badge + `/{slug}` + `Copy` & `Open` join link buttons)
* **Mobile Scannability & Hierarchy Gaps:**
  * PointPass already has a strong 4-card top row, **but** lacks a **time-period filter** (`Today / 30d / All Time`) on `OwnerOverview.tsx` and does not surface **Repeat Customers** vs. **One-Time Visitors** directly on the overview.
  * On mobile, the primary merchant action (**Open Cashier Scanner `/scan`** vs. **Download Counter QR**) should sit in a sticky/top-of-overview quick-action bar rather than being split across tabs.

---

## 3. Cashier Scanner & Redemption Ergonomics

### Benchmark State Machine (Boomerangme Scanner App + Loopy Loyalty Stamper)
1. **Identify:** Camera QR scan **or** manual search by **Name, Phone, Email, or Card Serial**.
2. **Inspect:** Display current stamp card progress (`X / target`) and whether a reward is unlocked.
3. **Act:**
   * **Add Stamps:** `+/-` stepper (default `+1`) → tap **Add Stamps** (`Stamp`).
   * **Redeem Reward:** When `stamps >= target`, highlight **Redeem Reward** CTA (deducts reward / resets cycle).
4. **Guardrails:** Explicit confirmation + single-flight lock so a double-tap at a busy counter never issues 2 stamps accidentally.

### PointPass Current Baseline (`src/routes/scan.tsx`)
PointPass's `CashierTerminal` (`scan.tsx`) is already well-engineered:
* **Identify:** Camera QR scanner + manual lookup (`normalizeCashierLookupQuery` supporting serial/phone) + `recentPasses` quick-recall list.
* **Act & Feedback:** `handleApplyAction("stamp" | "points" | "redeem", count)` (`L737-L840`) with Web Audio `playPOSChime("scan" | "stamp" | "reward" | "error")`, `triggerHaptic()`, and live Apple Wallet OTA sync status (`res.walletSync`).
* **Double-Stamp Guard:** Uses `isStampingRef.current || actionInProgress` (`L738`) + deterministic `idempotencyKey` (`pendingOpRef.current` cleared only after `res.recorded` succeeds).
* **Ergonomic Gap to Close:**
  * Add an explicit **cooldown / "Just Stamped" visual lock** (e.g., 2–3s or "Scan Next Customer" reset button) after `justUpdated: true` so a cashier distracted at the counter doesn't tap `+1 Stamp` twice on the same customer after the first request completes.
  * When `activePass.stamps >= activePass.targetStamps` (or `morphed === true`), visually elevate **Redeem Reward** as the sole primary CTA and de-emphasize `+1 Stamp` so cashiers don't accidentally over-stamp a completed card.

---

## 4. Saudi Arabic Copy & RTL Polish (Bonat Benchmark)

Bonat (`bonat.io/rewards`, `bonat.io/en/home`) uses warm, conversational Saudi Gulf phrasing (*"اشترِ، اجمع، استبدل، وكرّر"*, *"بالعافية عليك!"*, *"مكافأتك الجاية على بُعد زيارة"*, *"فرّح اللي تحبهم"*) rather than formal/literal translations.

| Surface | Current PointPass Arabic | Recommended Saudi Arabic | Why It's Better |
| :--- | :--- | :--- | :--- |
| **Pass Subline** (`dashboard.tsx` / `OwnerOverview.tsx`) | `شكراً لولائك` | `مكافأتك الجاية على بُعد زيارة` *(or `نورتنا! اجمع أختامك`)* | Warmer, progress-oriented (Bonat style) instead of generic translation |
| **Generic Fallback Reward** (`OwnerOverview.tsx` `L176`) | `مكافأة خاصة 🎁` | `مكافأة مجانية 🎁` | Clearer, direct value for Saudi customers |
| **Cashier Redeem Toast** (`scan.tsx` `L813`) | `تم استلام المكافأة بنجاح! تم تجديد البطاقة للدورة القادمة.` | `تم صرف المكافأة! بالعافية، وتجدّدت البطاقة لختم جديد.` | Shorter, natural POS/Saudi phrasing |
| **Stamp Added Toast** (`scan.tsx` `L809`) | `تمت إضافة ختم! تم تحديث رصيد Apple Wallet إلى X/Y` | `تم إضافة ختم ✓ رصيدك صار X من Y` | Faster to read at a busy counter |
| **Store Identity Subtitle** (`BusinessSetupStep.tsx` `L193`) | `أدخل اسم متجرك ورابط انضمام العملاء للبدء بتصميم بطاقتك.` | `اكتب اسم متجرك واختر نشاطك عشان نجهّز لك البطاقة.` | Friendly, conversational Saudi onboarding tone |
| **Loyalty Setup CTA** (`BusinessSetupStep.tsx` `L369`) | `متابعة لتصميم البطاقة` | `التالي: صمّم بطاقتك` | Action-first, matches modern Saudi SaaS flows |

---

## 5. Prioritized PointPass Action Plan (Punch-Card Mode)

Ordered by UX & conversion impact:

1. **Deduplicate `STAMP_ICONS` in Dashboard** — `src/routes/dashboard.tsx` (`L36`)
   * Import `STAMP_ICONS` from `src/lib/wallet-tier.ts` instead of the stale 7-icon hardcoded array so merchants editing their card later see all 12 icons (`🩺`, `🏋️`, `💆`, `💅`, `🛍️`, etc.).
2. **Elevate "Redeem Reward" & Post-Stamp Cooldown in Cashier Scanner** — `src/routes/scan.tsx` (`L737-L840` + action buttons UI)
   * When `stamps >= targetStamps`, promote `Redeem` to primary CTA and disable/dim `+1 Stamp`; after a successful stamp, show a brief `2.5s` cooldown or "Scan Next" state to prevent accidental repeat taps.
3. **Saudi Arabic Copy Pass** — `src/routes/scan.tsx`, `src/components/dashboard/OwnerOverview.tsx`, `src/components/onboarding/BusinessSetupStep.tsx`, `src/routes/dashboard.tsx`
   * Apply the Bonat-benchmarked Saudi Arabic phrasing from Section 4 across pass sublines, onboarding prompts, and cashier toasts.
4. **Add Earning Rule Hint + Stamp-Count Lock Note in Card Studio** — `src/components/onboarding/LoyaltySetupStep.tsx` & `src/components/onboarding/RewardSetupStep.tsx`
   * Add a 1-line helper explaining how stamps are earned (e.g., *"1 stamp per qualifying visit"*) and a subtle note that changing stamp target after launch affects active passes.
5. **Overview Quick-Action Bar & Period Toggle** — `src/components/dashboard/OwnerOverview.tsx`
   * Add a prominent **Open Cashier Scanner (`/scan`)** + **Download Counter QR** action pair at the top on mobile, and add a `30d / All Time` filter on the KPI row when `business_analytics` supports it.
6. **Add "Test Pass Scan" Step in Launch** — `src/components/onboarding/LaunchStep.tsx`
   * Include a 1-click *"Test a stamp in `/scan`"* prompt alongside the Counter QR download so merchants verify the loop before printing.

### Future Points-Mode Compatibility Note (What NOT to Hardcode)
1. **Do not hardcode `"stamp"` labels or `stamps / targetStamps` math in shared UI components** (`OwnerOverview.tsx`, `scan.tsx`, `PassPreview.tsx`) without checking `program_type` — keep `program_type: "stamp" | "points" | "coupon_morph"` branching intact.
2. **Do not couple `idempotencyKey` or `updateWalletPass` in `scan.tsx` exclusively to `count` integer stamps** — keep the `amountSar` parameter slot and `pointsDelta` analytics fields intact.
3. **Do not bake stamp-only copy into `template_id` serialization** (`wallet-tier.ts`) — keep `baseId__icon-__style-__preset-__tier-` strictly visual/tier metadata so a future Points Mode can reuse the exact same industry templates.
