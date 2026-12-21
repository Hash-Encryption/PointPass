import {
  finalIconToEmoji,
  getStampGridLayout,
  iconToEmoji,
  normalizeFinalStampIcon,
  type FinalStampIconKey,
  type StripStyle,
} from "./wallet-tier.ts";

export interface StripGeneratorOptions {
  targetStamps: number;
  stamps: number;
  brandColor?: string | null | undefined;
  accentColor?: string | null | undefined;
  stampIcon?: string | null | undefined;
  finalStampIcon?: FinalStampIconKey | string | null | undefined;
  stripStyle?: StripStyle | string | null | undefined;
}

export function resolveStampIcon(
  iconOrEmoji?: string | null,
  offerText?: string | null,
  brandColor?: string | null,
): string {
  const explicit = (iconOrEmoji ?? "").trim().toLowerCase();
  if (explicit) {
    if (explicit.includes("☕") || explicit.includes("coffee")) return "coffee";
    if (explicit.includes("🍔") || explicit.includes("burger")) return "burger";
    if (explicit.includes("🥐") || explicit.includes("bakery") || explicit.includes("croissant"))
      return "bakery";
    if (explicit.includes("✂") || explicit.includes("salon") || explicit.includes("scissor"))
      return "salon";
    if (explicit.includes("🚗") || explicit.includes("car")) return "car";
    if (explicit.includes("🩺") || explicit.includes("clinic")) return "clinic";
    if (explicit.includes("🏋") || explicit.includes("fitness") || explicit.includes("gym"))
      return "fitness";
    if (explicit.includes("💆") || explicit.includes("spa")) return "spa";
    if (explicit.includes("💅") || explicit.includes("nail")) return "nails";
    if (explicit.includes("🛍") || explicit.includes("retail")) return "retail";
    if (explicit.includes("🔥") || explicit.includes("flame")) return "flame";
    if (explicit.includes("❤") || explicit.includes("heart")) return "heart";
    if (explicit.includes("🎁") || explicit.includes("gift")) return "gift";
    if (explicit.includes("⭐") || explicit.includes("star")) return "star";
  }

  const combined = `${offerText ?? ""} ${brandColor ?? ""}`.toLowerCase();
  if (combined.includes("☕") || combined.includes("coffee") || combined.includes("#1a1412")) {
    return "coffee";
  }
  if (combined.includes("🍔") || combined.includes("burger") || combined.includes("#18181b")) {
    return "burger";
  }
  if (
    combined.includes("🥐") ||
    combined.includes("bakery") ||
    combined.includes("sweets") ||
    combined.includes("#26201e")
  ) {
    return "bakery";
  }
  if (combined.includes("✂") || combined.includes("salon") || combined.includes("#0f172a")) {
    return "salon";
  }
  if (combined.includes("🚗") || combined.includes("car") || combined.includes("#082f49")) {
    return "car";
  }
  if (combined.includes("🩺") || combined.includes("clinic") || combined.includes("health")) {
    return "clinic";
  }
  if (combined.includes("🏋") || combined.includes("fitness") || combined.includes("gym")) {
    return "fitness";
  }
  if (combined.includes("💆") || combined.includes("spa") || combined.includes("massage")) {
    return "spa";
  }
  if (combined.includes("💅") || combined.includes("nail") || combined.includes("#2e1065")) {
    return "nails";
  }
  if (combined.includes("🛍") || combined.includes("retail") || combined.includes("#431407")) {
    return "retail";
  }
  if (combined.includes("🔥") || combined.includes("flame")) {
    return "flame";
  }
  if (combined.includes("❤") || combined.includes("heart")) {
    return "heart";
  }
  if (combined.includes("🎁") || combined.includes("gift")) {
    return "gift";
  }
  return "star";
}

interface Slot {
  index: number;
  cx: number;
  cy: number;
  radius: number;
}

export function generateStampStripSvg(options: StripGeneratorOptions): string {
  const width = 1125;
  const height = 369;

  const brand = (options.brandColor || "#121214").trim();
  const accent = (options.accentColor || "#10B981").trim();
  const style: StripStyle =
    options.stripStyle === "nails_white" || options.stripStyle === "linear_dark"
      ? options.stripStyle
      : "pizzatown";

  const layout = getStampGridLayout(options.targetStamps || 8);
  const target = layout.total;
  const currentStamps = Math.max(0, options.stamps || 0);
  const iconKey = resolveStampIcon(options.stampIcon, null, options.brandColor);
  const iconEmoji = iconToEmoji(iconKey);
  const finalEmoji = finalIconToEmoji(normalizeFinalStampIcon(options.finalStampIcon));
  const finalRingStroke = "#F59E0B";

  // Dynamic centered layout matching strip-generator.ts 1:1
  const { rowCount, rows, maxCols } = layout;
  const maxHeightRadius = rowCount === 1 ? 56 : rowCount === 2 ? 48 : 35;
  const maxWidthRadius = Math.floor((960 - Math.max(0, maxCols - 1) * 16) / (2 * maxCols));
  const radius = Math.max(24, Math.min(maxHeightRadius, maxWidthRadius));
  const colGap = Math.max(14, Math.min(34, Math.round(radius * 0.45)));
  const rowGap = rowCount === 3 ? 22 : 34;
  const totalHeight = rowCount * radius * 2 + (rowCount - 1) * rowGap;
  const startY = Math.round((height - totalHeight) / 2 + radius);

  const slots: Slot[] = [];
  let slotIndex = 0;
  for (let r = 0; r < rows.length; r++) {
    const count = rows[r] ?? 0;
    const rowWidth = count * radius * 2 + Math.max(0, count - 1) * colGap;
    const startX = Math.round((width - rowWidth) / 2 + radius);
    const cy = Math.round(startY + r * (radius * 2 + rowGap));
    for (let c = 0; c < count; c++) {
      slots.push({
        index: slotIndex++,
        cx: Math.round(startX + c * (radius * 2 + colGap)),
        cy,
        radius,
      });
    }
  }

  // Build card container markup
  let cardMarkup = "";
  if (style === "nails_white") {
    cardMarkup = `<rect x="34" y="20" width="1057" height="329" rx="26" fill="#FFFFFF" />`;
  } else if (style === "linear_dark") {
    cardMarkup = `<rect x="34" y="20" width="1057" height="329" rx="24" fill="rgba(24,24,27,0.88)" stroke="rgba(255,255,255,0.12)" stroke-width="1.5" />`;
  } else {
    // pizzatown
    cardMarkup = `<rect x="34" y="20" width="1057" height="329" rx="24" fill="none" stroke="rgba(255,255,255,0.08)" stroke-width="1.5" />`;
  }

  // Build slots markup
  const slotsMarkup = slots
    .map((slot) => {
      const isStamped = slot.index < currentStamps;
      const isFinal = slot.index === target - 1;
      const displayEmoji = isFinal ? (finalEmoji ?? iconEmoji) : iconEmoji;
      const fontSize = Math.round(slot.radius * 0.92);
      const finalRing = isFinal ? ` stroke="${finalRingStroke}" stroke-width="3.5"` : "";

      if (style === "pizzatown") {
        if (isStamped) {
          return `
            <g>
              <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="#FFFFFF"${finalRing} />
              <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central">${displayEmoji}</text>
            </g>`;
        }
        return `
          <g>
            <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="rgba(17,17,19,0.94)" stroke="${isFinal ? finalRingStroke : "rgba(255,255,255,0.16)"}" stroke-width="${isFinal ? "3" : "1.5"}" />
            <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central" opacity="${isFinal ? "0.55" : "0.32"}">${displayEmoji}</text>
          </g>`;
      }

      if (style === "nails_white") {
        if (isStamped) {
          return `
            <g>
              <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="${accent}"${finalRing} />
              <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central">${displayEmoji}</text>
            </g>`;
        }
        return `
          <g>
            <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="#F3F4F6" stroke="${isFinal ? finalRingStroke : "#E5E7EB"}" stroke-width="${isFinal ? "3" : "1.5"}" />
            <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central" opacity="${isFinal ? "0.5" : "0.32"}">${displayEmoji}</text>
          </g>`;
      }

      // linear_dark
      if (isStamped) {
        return `
          <g>
            <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="${accent}" stroke="${isFinal ? finalRingStroke : "rgba(255,255,255,0.3)"}" stroke-width="${isFinal ? "3.5" : "1.5"}" />
            <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central">${displayEmoji}</text>
          </g>`;
      }

      if (isFinal) {
        return `
          <g>
            <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="rgba(255,255,255,0.05)" stroke="${finalRingStroke}" stroke-width="3" />
            <text x="${slot.cx}" y="${slot.cy + 2}" font-size="${fontSize}" text-anchor="middle" dominant-baseline="central" opacity="0.55">${displayEmoji}</text>
          </g>`;
      }

      const numFontSize = Math.round(slot.radius * 0.72);
      return `
        <g>
          <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.radius}" fill="rgba(255,255,255,0.05)" stroke="rgba(255,255,255,0.22)" stroke-width="2.5" />
          <text x="${slot.cx}" y="${slot.cy + 1}" font-size="${numFontSize}" font-weight="bold" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" text-anchor="middle" dominant-baseline="central" fill="#FFFFFF" opacity="0.5">${slot.index + 1}</text>
        </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">
  <rect width="${width}" height="${height}" fill="${brand}" />
  ${cardMarkup}
  ${slotsMarkup}
</svg>`;
}

export function generateStampStripSvgDataUri(options: StripGeneratorOptions): string {
  const svg = generateStampStripSvg(options);
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
