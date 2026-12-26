export type ContactPhone = { number: string; label?: string };
export type ContactCandidate = { name: string; phones: ContactPhone[] };
export type ContactValues = { name?: string; phone?: string };
export type ContactPickResult =
  | { kind: 'selected'; contact: ContactCandidate }
  | { kind: 'cancelled' | 'unsupported' | 'permission-required' | 'denied' | 'invalid' | 'error' };

export const CONTACT_FILE_MAX_BYTES = 64 * 1024;
export const CONTACT_FIELDS = ['name', 'tel'] as const;

export function normalizeDigits(value: string) {
  return value.replace(/[٠-٩۰-۹]/g, digit => {
    const n = digit.charCodeAt(0);
    return String(n >= 0x6f0 ? n - 0x6f0 : n - 0x660);
  });
}

// Keep the user's dialable international/local number, including + and
// familiar punctuation. The comparison key is separate from stored input.
export function cleanPhone(value: unknown): string {
  if (typeof value !== 'string') return '';
  return normalizeDigits(value.replace(/^tel:/i, '').replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim());
}
export function phoneDigits(value: unknown): string {
  return cleanPhone(value).replace(/\D/g, '');
}
export function phoneComparisonKey(value: unknown): string {
  const clean = cleanPhone(value);
  let digits = phoneDigits(clean);
  if (!digits) return '';
  if (digits.startsWith('00')) digits = digits.slice(2);
  // Only infer a country from an exact, recognizable Iraqi mobile pattern.
  if (/^07\d{9}$/.test(digits)) digits = '964' + digits.slice(1);
  if (/^96407\d{9}$/.test(digits)) digits = '964' + digits.slice(4);
  return digits;
}
export function samePhone(a: unknown, b: unknown) {
  const key = phoneComparisonKey(a);
  return !!key && key === phoneComparisonKey(b);
}
export function validContactPhone(value: string) {
  const clean = cleanPhone(value);
  if (!clean) return true;
  return clean.length <= 40 && /^[+\d\s()./#*;-]+$/.test(clean) && phoneDigits(clean).length >= 3;
}
export function matchesPhoneQuery(value: unknown, query: string): boolean {
  const digits = phoneDigits(query);
  if (!digits) return false;
  return samePhone(value, query)
    || phoneDigits(value).includes(digits) || phoneComparisonKey(value).includes(phoneComparisonKey(query));
}
function cleanName(value: unknown) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
    : '';
}
export function candidateFrom(name: unknown, numbers: readonly (string | ContactPhone)[]): ContactCandidate | null {
  const displayName = cleanName(name);
  const phones: ContactPhone[] = [];
  const seen = new Set<string>();
  for (const raw of numbers) {
    const number = cleanPhone(typeof raw === 'string' ? raw : raw?.number);
    const key = phoneComparisonKey(number);
    if (!number || !key || seen.has(key) || !validContactPhone(number)) continue;
    seen.add(key);
    const label = typeof raw === 'string' ? undefined : cleanName(raw?.label);
    phones.push({ number, ...(label ? { label } : {}) });
  }
  return displayName || phones.length ? { name: displayName, phones } : null;
}

// A multi-number contact requires a user choice; no first-number shortcut.
export type PhoneChoice = string | null | undefined;
export function initialPhoneChoice(candidate: ContactCandidate): PhoneChoice {
  return candidate.phones.length === 0 ? null
    : candidate.phones.length === 1 ? candidate.phones[0].number : undefined;
}
export function contactValues(candidate: ContactCandidate, choice: PhoneChoice): ContactValues | null {
  if (choice === undefined) return null;
  if (choice !== null && !candidate.phones.some(phone => phone.number === choice)) return null;
  if (!candidate.name && choice === null) return null;
  return { ...(candidate.name ? { name: candidate.name } : {}), ...(choice ? { phone: choice } : {}) };
}
export function overwritesContact(current: { name?: string; phone?: string }, values: ContactValues) {
  return (!!values.name && !!current.name?.trim() && values.name !== current.name.trim())
    || (!!values.phone && !!current.phone?.trim() && !samePhone(values.phone, current.phone));
}
export function nameComparisonKey(value: unknown) {
  return cleanName(value).normalize('NFKC').replace(/\s+/g, ' ').toLowerCase();
}
export type ContactRecord = { id: string; values: { name?: string; phoneNumber?: string; status?: string } };
export type ContactQuery = { name?: string; phone?: string; exact?: boolean };
export function contactRecordMatches(record: ContactRecord, query: ContactQuery): boolean {
  const name = nameComparisonKey(query.name);
  const phone = cleanPhone(query.phone);
  if (!name && !phone) return false;
  const rowName = nameComparisonKey(record.values.name);
  const nameMatch = !!name && (query.exact ? rowName === name : name.split(' ').every(word => rowName.includes(word)));
  const phoneMatch = !!phone && (query.exact ? samePhone(record.values.phoneNumber, phone) : matchesPhoneQuery(record.values.phoneNumber, phone));
  return nameMatch || phoneMatch;
}
export function exactContactMatches<T extends ContactRecord>(records: readonly T[], name: string, phone: string) {
  return records.filter(record => contactRecordMatches(record, { name, phone, exact: true }));
}
export function isPhoneOnlyName(value: string) {
  const clean = cleanPhone(value);
  return !!clean && /^[+\d\s()./#*;-]+$/.test(clean) && !!phoneDigits(clean);
}

export function fillContactForm<T extends { name?: string; phoneNumber?: string }>(current: T, values: ContactValues): T {
  return { ...current, ...(values.name ? { name: values.name } : {}),
    ...(values.phone ? { phoneNumber: values.phone } : {}) };
}

export function resolveExactCustomer<T extends ContactRecord & { incomplete?: boolean }>(
  records: readonly T[], name: string, phone: string,
): { kind: 'new' | 'ambiguous' } | { kind: 'existing'; record: T } {
  if (!records.length) return { kind: 'new' };
  const existing = records[0];
  return records.length === 1 && !existing.incomplete && existing.values.status === 'active'
    && nameComparisonKey(existing.values.name) === nameComparisonKey(name)
    && (!phone || samePhone(existing.values.phoneNumber, phone))
    ? { kind: 'existing', record: existing } : { kind: 'ambiguous' };
}

function splitVCardName(value: string) {
  const parts: string[] = [];
  let part = '', escaped = false;
  for (const char of value) {
    if (escaped) { part += '\\' + char; escaped = false; }
    else if (char === '\\') escaped = true;
    else if (char === ';') { parts.push(part); part = ''; }
    else part += char;
  }
  if (escaped) part += '\\';
  parts.push(part);
  return parts;
}
function decodeVCardText(value: string) {
  return value.replace(/\\([nN,;\\])/g, (_, ch: string) => ch.toLowerCase() === 'n' ? ' ' : ch).trim();
}

// Local, single-card import: ignore all non-name/phone fields, reject bulk
// address books and uncertain legacy encodings rather than parsing them.
export function parseSingleVCard(text: string): ContactCandidate | null {
  if (text.length > CONTACT_FILE_MAX_BYTES) return null;
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '');
  const lines = normalized.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.filter(line => /^BEGIN:VCARD$/i.test(line)).length !== 1
    || lines.filter(line => /^END:VCARD$/i.test(line)).length !== 1
    || !/^BEGIN:VCARD$/i.test(lines[0] ?? '') || !/^END:VCARD$/i.test(lines[lines.length - 1] ?? '')) return null;
  let fullName = '';
  let fallbackName = '';
  const phones: ContactPhone[] = [];
  for (const line of lines.slice(1, -1)) {
    const split = line.indexOf(':');
    if (split < 0) continue;
    const property = line.slice(0, split);
    const fieldParts = property.split(';')[0].split('.');
    const field = fieldParts[fieldParts.length - 1]?.toUpperCase();
    if (!['FN', 'N', 'TEL'].includes(field ?? '')) continue;
    if (/ENCODING=(?:QUOTED-PRINTABLE|B|BASE64)/i.test(property)) return null;
    const value = line.slice(split + 1);
    if (field === 'FN' && !fullName) fullName = decodeVCardText(value);
    if (field === 'N' && !fallbackName) {
      const parts = splitVCardName(value).map(decodeVCardText);
      fallbackName = [parts[1], parts[2], parts[0]].filter(Boolean).join(' ');
    }
    if (field === 'TEL') {
      const label = property.match(/(?:^|;)TYPE="?([A-Z-]+)"?/i)?.[1];
      phones.push({ number: decodeVCardText(value), label });
    }
  }
  return candidateFrom(fullName || fallbackName, phones);
}

export type BrowserContactPicker = {
  select: (fields: string[], options: { multiple: false }) => Promise<readonly {
    name?: readonly string[]; tel?: readonly string[];
  }[]>;
};

export function supportedWebPicker(secure: boolean, topLevel: boolean, picker: unknown): picker is BrowserContactPicker {
  return secure && topLevel && !!picker && typeof (picker as { select?: unknown }).select === 'function';
}

// The select call occurs synchronously in the button gesture; don't await a
// permission/properties probe before invoking the browser picker.
export async function selectBrowserContact(picker: BrowserContactPicker): Promise<ContactPickResult> {
  try {
    const pending = picker.select([...CONTACT_FIELDS], { multiple: false });
    const records = await pending;
    if (!records?.length) return { kind: 'cancelled' };
    if (records.length !== 1) return { kind: 'invalid' };
    const record = records[0];
    const names = Array.isArray(record?.name) ? record.name : [];
    const phones = Array.isArray(record?.tel) ? record.tel : [];
    const contact = candidateFrom(names.find(name => typeof name === 'string' && name.trim()), phones);
    return contact ? { kind: 'selected', contact } : { kind: 'invalid' };
  } catch (error) {
    const name = (error as { name?: string })?.name;
    return { kind: name === 'AbortError' ? 'cancelled' : name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'error' };
  }
}

export type NativeContactReadAdapter<T> = {
  pick: () => Promise<T | null>;
  readSelected: (selected: T) => Promise<{ name?: string | null; phones: ContactPhone[] }>;
  permissions: () => Promise<{ granted: boolean; canAskAgain: boolean } | null>;
};
export async function selectNativeContact<T>(adapter: NativeContactReadAdapter<T>): Promise<ContactPickResult> {
  try {
    const chosen = await adapter.pick();
    if (!chosen) return { kind: 'cancelled' };
    try {
      const details = await adapter.readSelected(chosen);
      const contact = candidateFrom(details.name, details.phones);
      return contact ? { kind: 'selected', contact } : { kind: 'invalid' };
    } catch {
      const status = await adapter.permissions().catch(() => null);
      return status && !status.granted
        ? { kind: status.canAskAgain ? 'permission-required' : 'denied' }
        : { kind: 'error' };
    }
  } catch { return { kind: 'error' }; }
}
