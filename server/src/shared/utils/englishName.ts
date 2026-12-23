/** Person names are standardized in English only (Mazen's ruling 2026-12-23),
 * so the same person never appears in Arabic in one place and English in another. */
export const ENGLISH_NAME_RE = /^[A-Za-z][A-Za-z .'-]*$/;
export const ENGLISH_NAME_MESSAGE =
  'لازم الاسم يتكتب بالإنجليزي بس، عشان كل الأسماء تبقى موحدة.';
