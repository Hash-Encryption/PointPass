import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildBaselineWalletPassPayload,
  buildWalletPassPayload,
  resolveColorPreset,
} from "../src/lib/wallet-payload.ts";
import {
  FREE_TIER_PRESETS,
  getStampGridLayout,
  iconToEmoji,
  nearestFreeColorPreset,
  parsePassTemplateMeta,
  resolveRestaurantBranding,
  serializePassTemplateMeta,
  syncRewardTextWithTargetStamps,
} from "../src/lib/wallet-tier.ts";

const payload = buildWalletPassPayload({
  serial: "pass-1",
  businessName: "PointPass Cafe",
  offer: "Free coffee",
  programType: "stamp",
  stamps: 3,
  points: 0,
  morphed: false,
  targetStamps: 9,
});

assert.equal(payload.barcodeValue, "pass-1");
assert.equal(payload.primaryFields[0].value, "3/9");
assert.equal(payload.backFields[0].changeMessage, "%@");

const coupon = buildWalletPassPayload({
  serial: "coupon-1",
  businessName: "PointPass Cafe",
  offer: "20% off",
  programType: "coupon_morph",
  stamps: 0,
  points: 0,
  morphed: false,
  targetStamps: 6,
});
assert.equal(coupon.primaryFields[0].label, "OFFER");
assert.equal(coupon.primaryFields[0].value, "20% off");

const morphed = buildWalletPassPayload({
  serial: "coupon-1",
  businessName: "PointPass Cafe",
  offer: "20% off",
  programType: "coupon_morph",
  stamps: 2,
  points: 0,
  morphed: true,
  targetStamps: 6,
});
assert.equal(morphed.primaryFields[0].label, "STAMPS");
assert.equal(morphed.primaryFields[0].value, "2/6");

const points = buildWalletPassPayload({
  serial: "points-1",
  businessName: "PointPass Cafe",
  offer: "Free coffee",
  programType: "points",
  stamps: 0,
  points: 150,
  morphed: false,
  targetStamps: 6,
});
assert.equal(points.primaryFields[0].label, "POINTS");
assert.equal(points.primaryFields[0].value, "150");

// Assert visual strip & template branding (Apple Wallet storeCard style in Pro mode)
const stripPass = buildWalletPassPayload({
  serial: "strip-pass-1",
  businessName: "Specialty Roaster",
  offer: "Free coffee of your choice",
  programType: "stamp",
  stamps: 3,
  points: 0,
  morphed: false,
  targetStamps: 8,
  brandColor: "#1A1412",
  accentColor: "#D97706",
  stripDataUri: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...",
});
assert.equal(stripPass.color, "#1A1412");
assert.equal(stripPass.stripURL, "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA...");
assert.equal(stripPass.primaryFields, undefined);
assert.equal(stripPass.headerFields[0].label, "STAMPS");
assert.equal(stripPass.headerFields[0].value, "3/8");
assert.equal(stripPass.secondaryFields[0].label, "REWARD");
assert.equal(stripPass.secondaryFields[0].value, "Free coffee of your choice");

// Assert HTTPS public stripURL takes precedence
const httpsStripPass = buildWalletPassPayload({
  serial: "strip-pass-https",
  businessName: "Specialty Roaster",
  offer: "Free coffee",
  programType: "stamp",
  stamps: 8,
  points: 0,
  morphed: false,
  targetStamps: 8,
  stripUrl: "https://pointpass.me/api/strip/bayroast.png?stamps=8&target=8",
  stripDataUri: "data:image/png;base64,fallback...",
});
assert.equal(
  httpsStripPass.stripURL,
  "https://pointpass.me/api/strip/bayroast.png?stamps=8&target=8",
);
assert.equal(httpsStripPass.headerFields[0].value, "8/8");

// Assert color preset resolver maps arbitrary hexes to valid WalletWallet presets
assert.equal(resolveColorPreset("#121214"), "dark");
assert.equal(resolveColorPreset("#09090b"), "dark");
assert.equal(resolveColorPreset("#10b981"), "green");
assert.equal(resolveColorPreset("#2563eb"), "blue");
assert.equal(resolveColorPreset("#dc2626"), "red");
assert.equal(resolveColorPreset("#d97706"), "orange");
assert.equal(resolveColorPreset("#7c3aed"), "purple");
assert.equal(resolveColorPreset(null, null), "dark");

// Assert curated dark template hexes with vibrant accents resolve to their vibrant color presets
assert.equal(resolveColorPreset("#18181B", "#EF4444"), "red");
assert.equal(resolveColorPreset("#082F49", "#06B6D4"), "blue");
assert.equal(resolveColorPreset("#1A1412", "#D97706"), "orange");
assert.equal(resolveColorPreset("#0F172A", "#8B5CF6"), "purple");
assert.equal(resolveColorPreset("#121214", "#10B981"), "green");

// Assert baseline fallback payload has 100% Free-tier compatibility with Emoji Progress Bar
const baseline = buildBaselineWalletPassPayload({
  serial: "free-pass-1",
  businessName: "Free Tier Business",
  offer: "Buy 5 Get 1",
  programType: "stamp",
  stamps: 2,
  points: 0,
  morphed: false,
  targetStamps: 6,
  brandColor: "#121214",
  accentColor: "#10b981",
  stampIcon: "🍔",
  stripUrl: "https://example.com/strip.png",
  stripDataUri: "data:image/png;base64,...",
  logoUrl: "https://example.com/logo.png",
});

// Pro-only properties MUST be omitted in baseline payload
assert.equal(baseline.stripURL, undefined, "Baseline payload must not contain stripURL");
assert.equal(baseline.color, undefined, "Baseline payload must not contain custom hex color");
assert.equal(baseline.logoURL, undefined, "Baseline payload must not contain logoURL");

// Free-compatible properties MUST be present
assert.equal(baseline.barcodeValue, "free-pass-1");
assert.equal(baseline.barcodeFormat, "QR");
assert.equal(baseline.logoText, "🍔 Free Tier Business");
assert.equal(baseline.colorPreset, "green");
assert.equal(baseline.headerFields[0].label, "STAMPS");
assert.equal(baseline.headerFields[0].value, "2/6");
assert.equal(baseline.primaryFields[0].label, "STAMP PROGRESS");
assert.equal(baseline.primaryFields[0].value, "🍔 🍔 ⚪ ⚪ ⚪ ⚪");
assert.equal(baseline.secondaryFields[0].label, "REMAINING");
assert.equal(baseline.secondaryFields[0].value, "4 left");
assert.equal(baseline.secondaryFields[1].label, "REWARD");
assert.equal(baseline.secondaryFields[1].value, "Buy 5 Get 1");

// Welcome stamp state: 1/5 with Burger
const welcomePass = buildBaselineWalletPassPayload({
  serial: "welcome-1",
  businessName: "Burger Bistro",
  offer: "Free burger meal of your choice 🍔",
  programType: "stamp",
  stamps: 1,
  points: 0,
  morphed: false,
  targetStamps: 5,
  brandColor: "#18181B",
  accentColor: "#EF4444",
  stampIcon: "🍔",
});
assert.equal(welcomePass.logoText, "🍔 Burger Bistro");
assert.equal(welcomePass.colorPreset, "red");
assert.equal(welcomePass.headerFields[0].value, "1/5");
assert.equal(welcomePass.primaryFields[0].label, "STAMP PROGRESS");
assert.equal(welcomePass.primaryFields[0].value, "🍔 ⚪ ⚪ ⚪ ⚪");
assert.equal(welcomePass.secondaryFields[0].value, "4 left");
assert.equal(welcomePass.secondaryFields[1].value, "Free burger meal of your choice 🍔");

// Anon pass-through test: Car Wash preset
const carwashPass = buildBaselineWalletPassPayload({
  serial: "carwash-1",
  businessName: "Speedy Wash",
  offer: "Free complete car wash 🚗",
  programType: "stamp",
  stamps: 1,
  points: 0,
  morphed: false,
  targetStamps: 5,
  brandColor: "#082F49",
  accentColor: "#06B6D4",
  stampIcon: "🚗",
});
assert.equal(carwashPass.logoText, "🚗 Speedy Wash");
assert.equal(carwashPass.colorPreset, "blue");
assert.equal(carwashPass.primaryFields[0].label, "STAMP PROGRESS");
assert.equal(carwashPass.primaryFields[0].value, "🚗 ⚪ ⚪ ⚪ ⚪");

// Reward unlocked baseline state
const unlockedBaseline = buildBaselineWalletPassPayload({
  serial: "free-pass-unlocked",
  businessName: "Free Tier Business",
  offer: "Free Pizza",
  programType: "stamp",
  stamps: 6,
  points: 0,
  morphed: false,
  targetStamps: 6,
});
assert.equal(unlockedBaseline.primaryFields[0].value, "⭐ REWARD UNLOCKED!");
assert.equal(unlockedBaseline.secondaryFields[0].value, "0 left");

// Explicit customizable finalStampIcon tests (gift & crown)
const giftFinalPass = buildBaselineWalletPassPayload({
  serial: "final-gift-1",
  businessName: "Cafe",
  offer: "Free Coffee",
  programType: "stamp",
  stamps: 1,
  points: 0,
  morphed: false,
  targetStamps: 5,
  stampIcon: "☕",
  finalStampIcon: "gift",
});
assert.equal(giftFinalPass.primaryFields[0].value, "☕ ⚪ ⚪ ⚪ 🎁");

const crownUnlockedPass = buildBaselineWalletPassPayload({
  serial: "final-crown-1",
  businessName: "Salon",
  offer: "Free Haircut",
  programType: "stamp",
  stamps: 5,
  points: 0,
  morphed: false,
  targetStamps: 5,
  stampIcon: "✂️",
  finalStampIcon: "crown",
});
assert.equal(crownUnlockedPass.primaryFields[0].value, "👑 REWARD UNLOCKED!");

// Assert cross-device metadata encoding and decoding
const serializedMeta = serializePassTemplateMeta({
  baseId: "burger",
  stampIcon: "🍔",
  stripStyle: "pizzatown",
  colorPreset: "red",
  tierMode: "free",
});
assert.equal(serializedMeta, "burger__icon-burger__style-pizzatown__preset-red__tier-free");
const parsedMeta = parsePassTemplateMeta(serializedMeta);
assert.equal(parsedMeta.baseId, "burger");
assert.equal(parsedMeta.stampIcon, "burger");
assert.equal(iconToEmoji(parsedMeta.stampIcon), "🍔");
assert.equal(parsedMeta.stripStyle, "pizzatown");
assert.equal(parsedMeta.colorPreset, "red");
assert.equal(parsedMeta.tierMode, "free");
assert.equal(parsedMeta.finalStampIcon, null);

// Final stamp metadata round-trip
const crownSerialized = serializePassTemplateMeta({
  baseId: "salon",
  stampIcon: "✂️",
  finalStampIcon: "crown",
  stripStyle: "pizzatown",
  colorPreset: "purple",
  tierMode: "free",
});
assert.equal(
  crownSerialized,
  "salon__icon-salon__style-pizzatown__preset-purple__tier-free__final-crown",
);
assert.equal(parsePassTemplateMeta(crownSerialized).finalStampIcon, "crown");

// Assert FREE_TIER_PRESETS exact hex values & nearestFreeColorPreset RGB mapping
assert.equal(FREE_TIER_PRESETS.orange, "#e65100");
assert.equal(FREE_TIER_PRESETS.red, "#dc2626");
assert.equal(FREE_TIER_PRESETS.blue, "#2563eb");
assert.equal(FREE_TIER_PRESETS.purple, "#7c3aed");
assert.equal(FREE_TIER_PRESETS.dark, "#18181b");
assert.equal(FREE_TIER_PRESETS.green, "#059669");

assert.equal(nearestFreeColorPreset("#e65100"), "orange");
assert.equal(nearestFreeColorPreset("#C2410C"), "orange");
assert.equal(nearestFreeColorPreset("#dc2626"), "red");
assert.equal(nearestFreeColorPreset("#2563eb"), "blue");
assert.equal(nearestFreeColorPreset("#7c3aed"), "purple");
assert.equal(nearestFreeColorPreset("#18181b"), "dark");
assert.equal(nearestFreeColorPreset("#121214"), "dark");
assert.equal(nearestFreeColorPreset("#059669"), "green");

// Assert Pro tier serialization stores nearest Free Tier colorPreset backup
const proSerialized = serializePassTemplateMeta({
  baseId: "tpl_stamp_coffee_8",
  stampIcon: "☕",
  stripStyle: "pizzatown",
  colorPreset: "green", // stale preset must be overridden by brandColor in Pro mode
  tierMode: "pro",
  brandColor: "#dc2626",
});
assert.equal(
  proSerialized,
  "tpl_stamp_coffee_8__icon-coffee__style-pizzatown__preset-red__tier-pro",
);

// Assert testpass DB row resolves consistently for both Free Tier web & WalletWallet payload
const testpassBranding = resolveRestaurantBranding({
  brandColor: "#e65100",
  templateId: "tpl_stamp_coffee_8__icon-coffee__style-pizzatown__preset-orange__tier-free",
  offerEn: "Free handcrafted coffee ☕",
  nameEn: "testpass",
});
assert.equal(testpassBranding.brandHex, "#e65100");
assert.equal(testpassBranding.colorPreset, "orange");
assert.equal(testpassBranding.stampIcon, "coffee");
assert.equal(testpassBranding.stampEmoji, "☕");
assert.equal(testpassBranding.tierMode, "free");

const testpassPayload = buildWalletPassPayload({
  serial: "PP-TESTPASS",
  businessName: "testpass",
  offer: "Free handcrafted coffee ☕",
  programType: "stamp",
  stamps: 1,
  points: 0,
  morphed: false,
  targetStamps: 8,
  brandColor: testpassBranding.brandHex,
  accentColor: testpassBranding.accentHex,
  stampIcon: testpassBranding.stampIcon,
  colorPreset: testpassBranding.colorPreset,
  stripStyle: testpassBranding.stripStyle,
  tierMode: testpassBranding.tierMode,
});
assert.equal(testpassPayload.colorPreset, "orange");
assert.equal(testpassPayload.logoText, "☕ testpass");
assert.equal(testpassPayload.headerFields[0].value, "1/8");
assert.equal(testpassPayload.primaryFields[0].value, "☕ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪");

// Assert Pro-to-Free fallback preserves restaurant's saved Free Tier backup (never emerald green)
const proBackupPayload = buildBaselineWalletPassPayload({
  serial: "PP-PROBACK",
  businessName: "Roastery",
  offer: "Free Latte",
  programType: "stamp",
  stamps: 2,
  points: 0,
  morphed: false,
  targetStamps: 8,
  brandColor: "#1A1412",
  stampIcon: "coffee",
  colorPreset: nearestFreeColorPreset("#D97706"),
});
assert.equal(proBackupPayload.colorPreset, "orange");
assert.equal(proBackupPayload.logoText, "☕ Roastery");

const walletSource = readFileSync(
  new URL("../src/lib/wallet.functions.ts", import.meta.url),
  "utf8",
);
const scanSource = readFileSync(new URL("../src/routes/scan.tsx", import.meta.url), "utf8");
const actionRpc = walletSource.indexOf('.rpc("cashier_apply_action"');
const walletUpdate = walletSource.indexOf('"PUT",', actionRpc);
assert.ok(actionRpc > 0 && walletUpdate > actionRpc, "Database action must precede wallet sync");
assert.ok(
  walletSource.slice(actionRpc, walletUpdate).includes("recorded: false as const"),
  "Rejected database actions must report not recorded",
);
assert.ok(
  walletSource.slice(walletUpdate).includes("recorded: true as const"),
  "Wallet failures after the RPC commit must report recorded",
);
assert.ok(walletSource.includes("status: 502"), "Network failures must return a wallet sync error");
assert.ok(scanSource.includes("cashierSession"), "Scan flow must retain the cashier session");
assert.ok(scanSource.includes('setPin("")'), "Scan flow must discard the PIN after unlock");
assert.ok(
  scanSource.includes("Action recorded, but wallet sync is unavailable"),
  "Scan flow must warn when a recorded action fails wallet sync",
);

// Shared balanced centered stamp grid layout tests (1-30)
const expectedLayouts = [
  [1, 1, [1], 1],
  [5, 1, [5], 5],
  [7, 2, [4, 3], 4],
  [10, 2, [5, 5], 5],
  [11, 2, [6, 5], 6],
  [13, 2, [7, 6], 7],
  [16, 2, [8, 8], 8],
  [17, 3, [6, 6, 5], 6],
  [19, 3, [7, 6, 6], 7],
  [23, 3, [8, 8, 7], 8],
  [29, 3, [10, 10, 9], 10],
  [30, 3, [10, 10, 10], 10],
];
for (const [total, rowCount, rows, maxCols] of expectedLayouts) {
  const layout = getStampGridLayout(total);
  assert.equal(layout.total, total, `layout.total for ${total}`);
  assert.equal(layout.rowCount, rowCount, `layout.rowCount for ${total}`);
  assert.deepEqual(layout.rows, rows, `layout.rows for ${total}`);
  assert.equal(layout.maxCols, maxCols, `layout.maxCols for ${total}`);
  assert.equal(
    layout.rows.reduce((a, b) => a + b, 0),
    total,
    `layout sum for ${total}`,
  );
}

// Reward text sync with targetStamps (EN + AR + non-numeric untouched)
assert.equal(syncRewardTextWithTargetStamps("Buy 9, get 1 free", 9, 13), "Buy 13, get 1 free");
assert.equal(
  syncRewardTextWithTargetStamps("Special reward after 8 visits", 8, 20),
  "Special reward after 20 visits",
);
assert.equal(
  syncRewardTextWithTargetStamps("اشترِ ٩ واحصل على واحدة مجاناً", 9, 13),
  "اشترِ ١٣ واحصل على واحدة مجاناً",
);
assert.equal(syncRewardTextWithTargetStamps("Free Drink", 8, 15), "Free Drink");
assert.equal(syncRewardTextWithTargetStamps("مشروب مجاني", 8, 15), "مشروب مجاني");

// Wallet text fallback: <=12 keeps emoji rows, >12 uses compact 10-segment bar + current/target
const twelvePass = buildBaselineWalletPassPayload({
  serial: "pass-12",
  businessName: "Cafe",
  offer: "Free Drink",
  programType: "stamp",
  stamps: 2,
  points: 0,
  morphed: false,
  targetStamps: 12,
  stampIcon: "☕",
});
assert.equal(twelvePass.primaryFields[0].value, "☕ ☕ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪ ⚪");

for (const [target, stamps, expectedBar] of [
  [13, 6, "▰▰▰▰▰▱▱▱▱▱ 6/13"],
  [17, 0, "▱▱▱▱▱▱▱▱▱▱ 0/17"],
  [23, 12, "▰▰▰▰▰▱▱▱▱▱ 12/23"],
  [30, 15, "▰▰▰▰▰▱▱▱▱▱ 15/30"],
]) {
  const longPass = buildBaselineWalletPassPayload({
    serial: `pass-${target}`,
    businessName: "Gym",
    offer: "Free Session",
    programType: "stamp",
    stamps,
    points: 0,
    morphed: false,
    targetStamps: target,
    stampIcon: "🏋️",
  });
  assert.equal(
    longPass.primaryFields[0].value,
    expectedBar,
    `progress bar for ${stamps}/${target}`,
  );
}

// Unlocked state for min (1) and max (30)
for (const edgeTarget of [1, 30]) {
  const unlockedEdge = buildBaselineWalletPassPayload({
    serial: `pass-unlocked-${edgeTarget}`,
    businessName: "Shop",
    offer: "Free Reward",
    programType: "stamp",
    stamps: edgeTarget,
    points: 0,
    morphed: false,
    targetStamps: edgeTarget,
    stampIcon: "⭐",
  });
  assert.equal(unlockedEdge.primaryFields[0].value, "⭐ REWARD UNLOCKED!");
  assert.equal(unlockedEdge.secondaryFields[0].value, "0 left");
}

console.log("All wallet payload and metadata tests passed successfully!");
