/** Person names are standardized in English only (Mazen's ruling 2026-12-23),
 * so the same person never appears in Arabic in one place and English in another. */
export const ENGLISH_NAME_RE = /^[A-Za-z][A-Za-z .'-]*$/;

export function isEnglishName(value: string): boolean {
  return ENGLISH_NAME_RE.test(value.trim());
}
