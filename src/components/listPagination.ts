export type Page<T, C = string> = { records: T[]; next: C | null };

// Read one extra record only so a count of exactly pageSize is not mistaken
// for a complete collection, and the extra record remains on the next page.
export function cursorPage<D, T, C>(docs: readonly D[], size: number, decode: (d: D) => T,
  cursor: (d: D) => C): Page<T, C> {
  const visible = docs.slice(0, size);
  return { records: visible.map(decode), next: docs.length > size ? cursor(visible[visible.length - 1]) : null };
}
export function mergeRows<T>(current: readonly T[], more: readonly T[], key: (row: T) => string): T[] {
  const rows = new Map(current.map(row => [key(row), row]));
  for (const row of more) rows.set(key(row), row);
  return [...rows.values()];
}
export function pageCaption(shown: number, loaded: number, hasMore: boolean, searching: boolean): string {
  return `${searching ? `نتائج البحث ${shown} من ` : ''}${loaded} سجل ${hasMore ? 'محمّل — توجد سجلات إضافية.' : 'محمّل.'}${searching && hasMore ? ' تابع البحث بتحميل الصفحة التالية.' : ''}`;
}
