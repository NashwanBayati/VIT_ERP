export const DIRECT_SEARCH_CAP = 50;
export type SearchFilter = { field: string; match: 'exact' | 'prefix'; values: string[] };
export type DirectSearchResult<T> = { records: T[]; limited: boolean };

// Firestore strings are ordered lexicographically by UTF-8 bytes. The next
// Unicode scalar after the last non-maximal scalar gives an exclusive upper
// bound, including supplementary-plane characters unlike a + "\uf8ff" hack.
export function prefixUpperBound(prefix: string): string | null {
  const points = Array.from(prefix);
  for (let i = points.length - 1; i >= 0; i--) {
    const code = points[i].codePointAt(0)!;
    if (code >= 0x10ffff) continue;
    const next = code === 0xd7ff ? 0xe000 : code + 1;
    return points.slice(0, i).join('') + String.fromCodePoint(next);
  }
  return null;
}

export function exact(field: string, values: readonly string[]): SearchFilter {
  return { field, match: 'exact', values: [...new Set(values.filter(Boolean))] };
}
export function prefix(field: string, value: string): SearchFilter {
  return { field, match: 'prefix', values: value ? [value] : [] };
}
export function searchableText(raw: string): string {
  const term = raw.trim();
  if (term.length > 120) throw new Error('Search term too long');
  return term;
}
// Exact stored form plus common dialable spellings; normalized duplicate
// detection is intentionally still a separate function and is not changed.
export function phoneSearchTerms(raw: string, cleaned: string, comparisonKey: string): string[] {
  const terms = [raw.trim(), cleaned];
  if (comparisonKey) {
    terms.push(comparisonKey, `+${comparisonKey}`, `00${comparisonKey}`);
    if (/^9647\d{9}$/.test(comparisonKey)) terms.push(`0${comparisonKey.slice(3)}`);
  }
  return [...new Set(terms.filter(value => value && value.length <= 40))];
}

// Spend one shared record-read budget across the explicit field queries.
// A full query result may have undiscovered rows, so do not claim completeness.
// Caller chooses priority, e.g. exact barcode before broad product-name prefix.
export async function boundedDirectSearch<T>(filters: readonly SearchFilter[],
  read: (filter: SearchFilter, maxRecords: number) => Promise<T[]>, key: (row: T) => string,
): Promise<DirectSearchResult<T>> {
  const records = new Map<string, T>();
  let remaining = DIRECT_SEARCH_CAP;
  let limited = false;
  for (const filter of filters) {
    if (!filter.values.length) continue;
    if (remaining === 0) { limited = true; break; }
    const requested = remaining;
    const rows = await read(filter, requested);
    if (rows.length >= requested) limited = true;
    remaining -= Math.min(rows.length, requested);
    for (const row of rows.slice(0, requested)) records.set(key(row), row);
  }
  return { records: [...records.values()], limited };
}
