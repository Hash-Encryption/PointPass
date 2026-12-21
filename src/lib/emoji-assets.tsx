import { useState } from "react";
import { emojiToIcon, type FinalStampIconKey } from "@/lib/wallet-tier";

export interface EmojiIconItem {
  key: string;
  emoji: string;
  src: string;
  labelEn: string;
  labelAr: string;
}

export interface FinalStampIconItem extends EmojiIconItem {
  key: FinalStampIconKey;
}

export interface BilingualRewardPreset {
  id: string;
  emoji: string;
  iconKey: string;
  en: string;
  ar: string;
}

export const STAMP_ICON_ITEMS: EmojiIconItem[] = [
  { key: "coffee", emoji: "☕", src: "/emojis/coffee.png", labelEn: "Coffee", labelAr: "قهوة" },
  { key: "star", emoji: "⭐", src: "/emojis/star.png", labelEn: "Star", labelAr: "نجمة" },
  { key: "burger", emoji: "🍔", src: "/emojis/burger.png", labelEn: "Burger", labelAr: "برجر" },
  { key: "bakery", emoji: "🥐", src: "/emojis/bakery.png", labelEn: "Bakery", labelAr: "مخبوزات" },
  { key: "salon", emoji: "✂️", src: "/emojis/salon.png", labelEn: "Salon", labelAr: "صالون" },
  { key: "car", emoji: "🚗", src: "/emojis/car.png", labelEn: "Car Wash", labelAr: "غسيل سيارة" },
  { key: "nails", emoji: "💅", src: "/emojis/nails.png", labelEn: "Nails", labelAr: "مناكير" },
  { key: "fitness", emoji: "🏋️", src: "/emojis/fitness.png", labelEn: "Gym", labelAr: "لياقة" },
  { key: "spa", emoji: "💆", src: "/emojis/spa.png", labelEn: "Spa", labelAr: "سبا" },
  { key: "retail", emoji: "🛍️", src: "/emojis/retail.png", labelEn: "Retail", labelAr: "تسوق" },
  { key: "flame", emoji: "🔥", src: "/emojis/flame.png", labelEn: "Flame", labelAr: "شعلة" },
  { key: "heart", emoji: "❤️", src: "/emojis/heart.png", labelEn: "Heart", labelAr: "قلب" },
];

export const FINAL_STAMP_ICON_ITEMS: FinalStampIconItem[] = [
  {
    key: "sparkles",
    emoji: "✨",
    src: "/emojis/sparkles.png",
    labelEn: "Sparkles",
    labelAr: "لمعان",
  },
  { key: "crown", emoji: "👑", src: "/emojis/crown.png", labelEn: "Crown", labelAr: "تاج" },
  { key: "trophy", emoji: "🏆", src: "/emojis/trophy.png", labelEn: "Trophy", labelAr: "كأس" },
  { key: "party", emoji: "🎉", src: "/emojis/party.png", labelEn: "Party", labelAr: "احتفال" },
  { key: "check", emoji: "✅", src: "/emojis/check.png", labelEn: "Check", labelAr: "صح" },
  { key: "gift", emoji: "🎁", src: "/emojis/gift.png", labelEn: "Gift", labelAr: "هدية" },
];

export const BILINGUAL_REWARD_PRESETS: BilingualRewardPreset[] = [
  {
    id: "free-drink",
    emoji: "☕",
    iconKey: "coffee",
    en: "Free Drink",
    ar: "مشروب مجاني",
  },
  {
    id: "free-dessert",
    emoji: "🥐",
    iconKey: "bakery",
    en: "Free Dessert",
    ar: "حلى مجاني",
  },
  {
    id: "50-off",
    emoji: "🔥",
    iconKey: "flame",
    en: "50% Off",
    ar: "خصم 50%",
  },
  {
    id: "free-coffee",
    emoji: "☕",
    iconKey: "coffee",
    en: "Free Specialty Coffee",
    ar: "قهوة مختصة مجانية",
  },
  {
    id: "free-meal",
    emoji: "🍔",
    iconKey: "burger",
    en: "Free Meal",
    ar: "وجبة مجانية",
  },
  {
    id: "free-service",
    emoji: "✨",
    iconKey: "sparkles",
    en: "Free Service",
    ar: "خدمة مجانية",
  },
];

const EXTRA_EMOJI_ASSETS: Record<string, { src: string; emoji: string }> = {
  clinic: { src: "/emojis/clinic.png", emoji: "🩺" },
  gift: { src: "/emojis/gift.png", emoji: "🎁" },
  palette: { src: "/emojis/palette.png", emoji: "🎨" },
  sparkles: { src: "/emojis/sparkles.png", emoji: "✨" },
  crown: { src: "/emojis/crown.png", emoji: "👑" },
  trophy: { src: "/emojis/trophy.png", emoji: "🏆" },
  party: { src: "/emojis/party.png", emoji: "🎉" },
  check: { src: "/emojis/check.png", emoji: "✅" },
};

const EMOJI_CHAR_TO_KEY: Record<string, string> = {
  "☕": "coffee",
  "⭐": "star",
  "🍔": "burger",
  "🥐": "bakery",
  "✂️": "salon",
  "✂": "salon",
  "🚗": "car",
  "💅": "nails",
  "🏋️": "fitness",
  "🏋": "fitness",
  "💆": "spa",
  "🛍️": "retail",
  "🛍": "retail",
  "🔥": "flame",
  "❤️": "heart",
  "❤": "heart",
  "🩺": "clinic",
  "🎁": "gift",
  "🎨": "palette",
  "✨": "sparkles",
  "👑": "crown",
  "🏆": "trophy",
  "🎉": "party",
  "✅": "check",
};

const ALL_KEY_TO_EMOJI: Record<string, string> = {
  ...Object.fromEntries(STAMP_ICON_ITEMS.map((item) => [item.key, item.emoji])),
  ...Object.fromEntries(FINAL_STAMP_ICON_ITEMS.map((item) => [item.key, item.emoji])),
  ...Object.fromEntries(Object.entries(EXTRA_EMOJI_ASSETS).map(([key, v]) => [key, v.emoji])),
};

export function resolveEmojiAssetKey(iconOrEmoji?: string | null): string {
  if (!iconOrEmoji) return "star";
  const clean = iconOrEmoji.trim();
  const byChar = EMOJI_CHAR_TO_KEY[clean];
  if (byChar) return byChar;
  const lower = clean.toLowerCase();
  if (lower in ALL_KEY_TO_EMOJI) return lower;
  return emojiToIcon(clean);
}

export function getEmojiAssetSrc(iconOrEmoji?: string | null): string {
  const key = resolveEmojiAssetKey(iconOrEmoji);
  const stampItem = STAMP_ICON_ITEMS.find((item) => item.key === key);
  if (stampItem) return stampItem.src;
  const finalItem = FINAL_STAMP_ICON_ITEMS.find((item) => item.key === key);
  if (finalItem) return finalItem.src;
  const extra = EXTRA_EMOJI_ASSETS[key];
  if (extra) return extra.src;
  return "/emojis/star.png";
}

export function getEmojiFallbackChar(iconOrEmoji?: string | null): string {
  const key = resolveEmojiAssetKey(iconOrEmoji);
  return ALL_KEY_TO_EMOJI[key] ?? (iconOrEmoji || "⭐");
}

export interface EmojiIconProps {
  icon?: string | null | undefined;
  size?: number | undefined;
  className?: string | undefined;
  alt?: string | undefined;
}

export function EmojiIcon({ icon, size = 20, className = "", alt = "" }: EmojiIconProps) {
  const [failed, setFailed] = useState(false);
  const src = getEmojiAssetSrc(icon);

  if (failed) {
    return (
      <span
        className={`inline-flex items-center justify-center leading-none select-none ${className}`}
        style={{ width: size, height: size, fontSize: Math.round(size * 0.82) }}
        aria-hidden={alt ? undefined : true}
      >
        {getEmojiFallbackChar(icon)}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      width={size}
      height={size}
      draggable={false}
      decoding="async"
      onError={() => setFailed(true)}
      className={`inline-block shrink-0 select-none object-contain ${className}`}
      style={{ width: size, height: size }}
    />
  );
}
