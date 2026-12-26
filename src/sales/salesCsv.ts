// A complete range-based sales-document export, not a financial ledger.
// This pure module does not read Firestore or invoke any download APIs.
const dayFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit',
});
function iraqDay(date: unknown): string | null {
  const actual = date instanceof Date ? date : date && typeof date === 'object' && typeof (date as { toDate?: unknown }).toDate === 'function'
    ? (date as { toDate: () => Date }).toDate() : undefined;
  if (!(actual instanceof Date) || !Number.isFinite(actual.getTime())) return null;
  const parts = dayFormat.formatToParts(actual);
  return ['year', 'month', 'day'].map(name => parts.find(part => part.type === name)?.value ?? '').join('-');
}
function validDay(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  return iraqDay(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 9))) === value;
}
export function invoiceCsvDefaultRange(now = new Date()) {
  const to = iraqDay(now);
  if (!to) throw new Error('Invalid date');
  return { from: `${to.slice(0, 7)}-01`, to };
}
export type SalesCsvRange = { from: string; to: string };
export function validateSalesCsvRange(from: string, to: string): SalesCsvRange {
  const range = { from: from.trim(), to: to.trim() };
  if (!validDay(range.from) || !validDay(range.to) || range.from > range.to) throw new Error('أدخل فترة صحيحة بالتنسيق YYYY-MM-DD، من تاريخ إلى تاريخ.');
  return range;
}

// Quoting alone does not neutralize spreadsheet formulas; prefix risky text
// with apostrophe even after leading whitespace/BOM. Amounts are validated
// numeric values and never passed through this text auto-detection.
export function safeCsvCell(value: string | number): string {
  let raw = String(value);
  if (typeof value === 'string' && (/^[\t\r\n]/u.test(raw) || /^[\s\uFEFF\u200B-\u200F\u202A-\u202E\u2066-\u2069]*[=+\-@＝＋－＠]/u.test(raw))) raw = `'${raw}`;
  return `"${raw.replace(/"/g, '""')}"`;
}
const safeAmount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const label = (v: unknown) => typeof v === 'string' ? v : '';
const paymentLabel = (v: unknown) => v === 'cash' ? 'نقدي' : v === 'transfer' ? 'تحويل' : v === 'debt' ? 'آجل (دين)' : 'غير محددة';
function customerLabel(data: Record<string, unknown>) {
  const name = label(data.customerName).trim();
  if (!label(data.customerId) && /^(?:زبون\s+نقدي|عميل\s+نقدي|بدون\s+عميل(?:\s+مسجل)?|بدون\s+زبون|بيع\s+نقدي)$/u.test(name)) return 'بدون عميل مسجل';
  return name || (label(data.customerId) ? 'اسم العميل غير متاح' : 'بدون عميل مسجل');
}
export type SalesCsvRecord = { id: string; data: Record<string, unknown> };
export type SalesCsvResult = { csv: string; count: number; undated: number; filename: string };
export function makeSalesCsv(records: readonly SalesCsvRecord[], range: SalesCsvRange): SalesCsvResult {
  const checkedRange = validateSalesCsvRange(range.from, range.to);
  const rows: { date: string; id: string; columns: (string | number)[] }[] = [];
  const seen = new Set<string>();
  let undated = 0;
  for (const record of records) {
    if (!record.id || seen.has(record.id)) throw new Error('تعذر تأكيد اكتمال قراءة الفواتير. أعد المحاولة.');
    seen.add(record.id);
    const data = record.data;
    // Use the original invoice date where available, including older records.
    const date = iraqDay(data.invoiceDate) ?? iraqDay(data.createdAt) ?? iraqDay(data.soldAt);
    if (!date) { undated++; continue; }
    if (date < checkedRange.from || date > checkedRange.to) continue;
    if (!label(data.invoiceNumber).trim() || !safeAmount(data.total) || !safeAmount(data.paidAmount)
      || !safeAmount(data.remainingAmount) || !['posted','returned','cancelled','draft'].includes(label(data.status))) {
      throw new Error('تعذر تصدير الفترة: توجد فاتورة ببيانات غير مكتملة. راجع الفواتير ثم أعد المحاولة.');
    }
    const temporary = data.status === 'draft' || /^TMP-/i.test(label(data.invoiceNumber));
    const posted = data.status === 'posted' && !temporary;
    const status = temporary ? 'مسودة' : data.status === 'returned' ? 'مرتجعة (غير مستحقة)' : data.status === 'cancelled' ? 'ملغاة (غير مستحقة)' : 'مرحّلة';
    rows.push({ date, id: record.id, columns: [
      date, label(data.invoiceNumber), customerLabel(data), label(data.warehouseName), data.total,
      data.paidAmount, data.remainingAmount, posted ? data.remainingAmount : '', paymentLabel(data.paymentMethod),
      posted && data.remainingAmount > 0 ? iraqDay(data.dueDate) ?? '' : '', status,
    ] });
  }
  rows.sort((a,b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const header = ['تاريخ الفاتورة','رقم الفاتورة','العميل','المخزن','إجمالي الفاتورة (IQD)','المدفوع المسجل (IQD)','الرصيد المسجل (IQD)','المتبقي للتحصيل في الفاتورة المرحّلة (IQD)','طريقة الدفع عند الإصدار','تاريخ الاستحقاق','حالة المستند'];
  const csv = '\uFEFF' + [header, ...rows.map(row => row.columns)].map(columns => columns.map(safeCsvCell).join(',')).join('\r\n');
  return { csv, count: rows.length, undated, filename: `vit-sales-${checkedRange.from}-to-${checkedRange.to}.csv` };
}

// Every page must be confirmed before a download. Duplicate/repeating IDs are
// treated as a failed read, not as permission to silently export a partial file.
export async function collectSalesCsvPages(load: (cursor?: string) => Promise<{ records: SalesCsvRecord[]; nextId: string | null }>) {
  const records: SalesCsvRecord[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = await load(cursor);
    for (const record of page.records) {
      if (!record.id || seen.has(record.id)) throw new Error('تعذر تأكيد اكتمال قراءة الفواتير.');
      seen.add(record.id); records.push(record);
    }
    if (!page.nextId) return records;
    if (!page.records.length || page.nextId !== page.records[page.records.length - 1].id || page.nextId === cursor) throw new Error('تعذر تأكيد اكتمال قراءة الفواتير.');
    cursor = page.nextId;
  }
}
