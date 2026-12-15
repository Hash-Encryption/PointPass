export type BilingualLang = "en" | "ar";

/**
 * Resolves a bilingual text pair cleanly with safe fallback:
 * - When lang is 'ar': returns trimmed Arabic if present, else trimmed English, else fallback.
 * - When lang is 'en': returns trimmed English if present, else trimmed Arabic, else fallback.
 */
export function resolveBilingualText(
  en: string | null | undefined,
  ar: string | null | undefined,
  lang: BilingualLang,
  fallback = "",
): string {
  const cleanEn = en?.trim() || "";
  const cleanAr = ar?.trim() || "";
  if (lang === "ar") {
    return cleanAr || cleanEn || fallback;
  }
  return cleanEn || cleanAr || fallback;
}
