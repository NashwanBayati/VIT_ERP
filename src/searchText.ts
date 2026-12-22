// Arabic-aware search matching shared by products, master data and the
// sales pickers. Names typed on different keyboards vary in hamza forms
// (اختبار / إختبار), ة/ه, ي/ى and Arabic-Indic digits, so both the query
// and the record text are normalized before comparing.
export function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ٰٟ]/g, '') // diacritics
    .replace(/ـ/g, '') // tatweel
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));
}

// Partial search: every typed word must match the record text. Letter
// tokens also match inside a word, so «اختبار كامل» finds a name stored
// without spaces («اختباركامل ناشوان»); numeric tokens stay word-prefix
// so «عميل 1» does not match every phone containing 1.
export function matchesSearch(haystack: string, query: string): boolean {
  const normalized = normalizeSearchText(haystack);
  const words = normalized.split(/\s+/).filter(Boolean);
  return normalizeSearchText(query).split(/\s+/).filter(Boolean)
    .every((token) => words.some((word) => word.startsWith(token))
      || (/[^\d]/.test(token) && normalized.includes(token)));
}
