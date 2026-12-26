// Presentation-only audit projections. No writes, inferred stock opening
// balances, guessed tender, or refund amounts derived from invoices.
export type LedgerKind = 'movement' | 'tender';
export type LedgerSource = 'inventoryMovements' | 'payments' | 'refunds';
export type LedgerRange = { mode: 'all' } | { mode: 'period'; from: string; to: string };
export type LedgerCursor = { scope: string; source: LedgerSource; lastId: string; lastCreatedAt?: unknown };
export type LedgerIdentity = { companyId: string; userId: string; kind: LedgerKind; range: LedgerRange };
export type LedgerPage<T> = { records: T[]; next: LedgerCursor | null };
export type LedgerContext = { financeMode: 'legacy' | 'server-v2' | 'unknown'; activatedAt: Date | null };
export type LedgerMember = { role?: unknown; status?: unknown; permissions?: unknown };
export const LEDGER_PAGE_SIZE = 30;

const iraqFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
const nf = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export function observedLedgerDate(value: unknown): Date | null {
  try {
    const date = value instanceof Date ? value : value && typeof value === 'object' && typeof (value as { toDate?: unknown }).toDate === 'function'
      ? (value as { toDate: () => Date }).toDate() : null;
    return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
  } catch { return null; }
}
export function ledgerDateKey(date: Date): string {
  const parts = iraqFormat.formatToParts(date);
  return ['year', 'month', 'day'].map(name => parts.find(part => part.type === name)?.value ?? '').join('-');
}
export function ledgerDateLabel(date: Date | null) { return date ? timeFormat.format(date) : 'تاريخ غير موثق'; }
export function ledgerNumber(value: number | null) { return value === null ? 'غير متاح' : nf.format(value); }
export function ledgerSignedQuantity(value: number | null) { return value === null ? 'غير متاح' : `${value > 0 ? '+' : ''}${nf.format(value)}`; }
export function ledgerDefaultRange(now = new Date()): Extract<LedgerRange, { mode: 'period' }> {
  const to = ledgerDateKey(now);
  return { mode: 'period', from: `${to.slice(0,7)}-01`, to };
}
function validCivilDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T12:00:00+03:00`);
  return Number.isFinite(date.getTime()) && ledgerDateKey(date) === value;
}
export function validateLedgerRange(range: LedgerRange): LedgerRange {
  if (range.mode === 'all') return { mode: 'all' };
  const from = range.from.trim(), to = range.to.trim();
  if (!validCivilDay(from) || !validCivilDay(to) || from > to) throw new Error('أدخل فترة صحيحة بالتنسيق YYYY-MM-DD.');
  return { mode: 'period', from, to };
}
// Iraqi civil dates in current VIT accounting are UTC+03:00. The exclusive
// upper boundary makes a record exactly at the next midnight unambiguously out.
export function ledgerDateBounds(range: Extract<LedgerRange, { mode: 'period' }>) {
  const checked = validateLedgerRange(range) as typeof range;
  return { start: new Date(`${checked.from}T00:00:00+03:00`), end: new Date(new Date(`${checked.to}T00:00:00+03:00`).getTime() + 86400000) };
}
export function ledgerScope(identity: LedgerIdentity): string {
  return JSON.stringify([identity.companyId, identity.userId, identity.kind, validateLedgerRange(identity.range)]);
}
export function sourcesFor(kind: LedgerKind): readonly LedgerSource[] { return kind === 'movement' ? ['inventoryMovements'] : ['payments', 'refunds']; }
export function assertLedgerCursor(identity: LedgerIdentity, source: LedgerSource, cursor?: LedgerCursor | null) {
  if (!sourcesFor(identity.kind).includes(source)) throw new Error('مصدر السجل غير متاح.');
  if (cursor && (cursor.scope !== ledgerScope(identity) || cursor.source !== source || !validLedgerId(cursor.lastId) || (identity.range.mode === 'period' && !observedLedgerDate(cursor.lastCreatedAt)))) throw new Error('مؤشر الصفحة لا يطابق نطاق التقرير.');
}
export function validLedgerId(value: unknown): value is string { return typeof value === 'string' && value.length > 0 && value.length <= 150 && !value.includes('/'); }
function permissiveRole(role: unknown) { return typeof role === 'string' && ['owner','admin','sales','warehouse','accounting'].includes(role); }
// Match the existing permission semantics for these new report entry points;
// do not silently grant a tender view to sales-only users without dashboard.
export function ledgerPermission(kind: LedgerKind, member: LedgerMember) {
  if (member.status !== 'active' || !permissiveRole(member.role)) return false;
  if (member.role === 'owner' || member.role === 'admin') return true;
  const key = kind === 'movement' ? 'inventory' : 'dashboard';
  if (member.permissions && typeof member.permissions === 'object') {
    const p = member.permissions as Record<string, unknown>;
    return p[key] === true || (key === 'inventory' && p.warehouses === true);
  }
  if (member.permissions !== undefined) return false;
  return member.role === 'sales' || (kind === 'movement' ? member.role === 'warehouse' : member.role === 'accounting');
}
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const idValue = (value: unknown) => validLedgerId(value) ? value : '';
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const positiveAmount = (value: unknown): value is number => integer(value) && value > 0;

export const MOVEMENT_TYPES = {
  sale: 'بيع', return: 'إرجاع بيع (مخزون)', adjustment: 'تسوية مخزون', purchase: 'شراء / استلام', purchase_receipt: 'استلام بضاعة',
  transfer_in: 'تحويل وارد', transfer_out: 'تحويل صادر', count_adjustment: 'فرق جرد',
} as const;
export type MovementType = keyof typeof MOVEMENT_TYPES | 'unknown';
export type MovementRecord = {
  id: string; source: 'inventoryMovements'; documentId: string; date: Date | null;
  movementType: MovementType; storedType: string; productId: string; warehouseId: string;
  productLabel: string; productSku: string; warehouseLabel: string; quantity: number | null;
  beforeQuantity: number | null; afterQuantity: number | null; referenceId: string; referenceType: string;
  creditNoteId: string; note: string; createdBy: string; requestId: string; incomplete: boolean;
};
export function movementTypeLabel(row: MovementRecord) { return row.movementType === 'unknown' ? 'نوع غير موثق' : MOVEMENT_TYPES[row.movementType]; }
export function decodeMovement(id: string, data: Record<string, unknown>): MovementRecord {
  const storedType = text(data.type);
  const movementType: MovementType = Object.prototype.hasOwnProperty.call(MOVEMENT_TYPES, storedType) ? storedType as keyof typeof MOVEMENT_TYPES : 'unknown';
  const date = observedLedgerDate(data.createdAt);
  const productId = idValue(data.productId), warehouseId = idValue(data.warehouseId);
  const quantity = integer(data.quantity) ? data.quantity : null;
  const beforeQuantity = integer(data.beforeQuantity) ? data.beforeQuantity : null;
  const afterQuantity = integer(data.afterQuantity) ? data.afterQuantity : null;
  const signConflict = quantity !== null && ((['sale','transfer_out'].includes(movementType) && quantity > 0) || (['purchase','purchase_receipt','return','transfer_in'].includes(movementType) && quantity < 0));
  // Before/after only when actually stored and internally consistent. Never
  // reconstruct historical balances from today’s warehouseStock or movements.
  const balanceConflict = beforeQuantity !== null && afterQuantity !== null && quantity !== null && afterQuantity - beforeQuantity !== quantity;
  return { id:`inventoryMovements:${id}`, source:'inventoryMovements', documentId:id,date,movementType,storedType,productId,warehouseId,
    productLabel:'',productSku:'',warehouseLabel:'',quantity,beforeQuantity:balanceConflict?null:beforeQuantity,afterQuantity:balanceConflict?null:afterQuantity,
    referenceId:idValue(data.referenceId),referenceType:text(data.referenceType),creditNoteId:idValue(data.creditNoteId),note:text(data.note),createdBy:idValue(data.createdBy),requestId:idValue(data.requestId),
    incomplete: !date || !productId || !warehouseId || quantity === null || movementType === 'unknown' || signConflict || balanceConflict };
}
export type TenderMethod = 'cash' | 'transfer' | 'unknown';
export type TenderRecord = {
  id: string; source: 'payments' | 'refunds'; documentId: string; date: Date | null; amount: number | null;
  method: TenderMethod; verification: 'documented' | 'legacy' | 'unverified'; direction: 'receipt' | 'refund';
  origin: 'initial' | 'collection' | 'unknown'; invoiceNumber: string; saleId: string; creditNumber: string; creditNoteId: string; createdBy: string; requestId: string;
};
export function decodeTender(source: TenderRecord['source'], id: string, data: Record<string, unknown>): TenderRecord {
  const date = observedLedgerDate(data.createdAt), amount = positiveAmount(data.amount) ? data.amount : null;
  const saleId = idValue(data.saleId), creditNoteId = idValue(data.creditNoteId), creditNumber = text(data.creditNumber), invoiceNumber = text(data.invoiceNumber), createdBy = idValue(data.createdBy), requestId = idValue(data.requestId);
  const origin: TenderRecord['origin'] = data.origin === 'initial' || data.origin === 'collection' ? data.origin : 'unknown';
  const properDirection = source === 'payments' ? data.direction === 'customer' : data.direction === 'refund';
  const validMethod = data.method === 'cash' || data.method === 'transfer';
  const linked = !!saleId && !!invoiceNumber && (source === 'payments' ? origin !== 'unknown' : !!creditNoteId && !!creditNumber);
  const documented = data.financeVersion === 2 && !!date && amount !== null && properDirection && validMethod && linked && !!createdBy && !!requestId;
  const legacy = source === 'payments' && (data.financeVersion === undefined || data.financeVersion === 1) && properDirection && !!date && amount !== null && !!saleId;
  return { id:`${source}:${id}`,source,documentId:id,date,amount,method:documented ? data.method as 'cash' | 'transfer' : 'unknown',
    verification:documented?'documented':legacy?'legacy':'unverified',direction:source==='payments'?'receipt':'refund',origin,invoiceNumber,saleId,creditNumber,creditNoteId,createdBy,requestId };
}
export function tenderMethodLabel(method: TenderMethod) { return method === 'cash' ? 'نقدي' : method === 'transfer' ? 'تحويل' : 'غير موثقة'; }
export function tenderVerificationLabel(row: TenderRecord) { return row.verification === 'documented' ? 'مسجلة بطريقة موثقة' : row.verification === 'legacy' ? 'قبض قديم — طريقة غير موثقة' : 'سجل غير مكتمل التوثيق'; }
export type TenderSummary = { cashReceived: number; cashRefunded: number; transferReceived: number; transferRefunded: number; legacyReceived: number; documentedCount: number; legacyCount: number; unverifiedCount: number; overflow: boolean };
export function summarizeTender(records: readonly TenderRecord[]): TenderSummary {
  const s: TenderSummary = { cashReceived:0,cashRefunded:0,transferReceived:0,transferRefunded:0,legacyReceived:0,documentedCount:0,legacyCount:0,unverifiedCount:0,overflow:false };
  const seen = new Set<string>();
  for (const row of records) {
    if (seen.has(row.id)) { s.overflow = true; continue; }
    seen.add(row.id);
    if (row.verification === 'legacy' && row.direction === 'receipt' && row.amount !== null) {
      s.legacyCount++; s.legacyReceived += row.amount; continue;
    }
    if (row.verification !== 'documented' || row.amount === null || row.method === 'unknown') { s.unverifiedCount++; continue; }
    s.documentedCount++;
    if (row.method === 'cash') { if (row.direction === 'receipt') s.cashReceived += row.amount; else s.cashRefunded += row.amount; }
    else { if (row.direction === 'receipt') s.transferReceived += row.amount; else s.transferRefunded += row.amount; }
  }
  s.overflow ||= [s.cashReceived,s.cashRefunded,s.transferReceived,s.transferRefunded,s.legacyReceived].some(value=>!Number.isSafeInteger(value));
  return s;
}
export function ledgerCoverage(range: LedgerRange, context: LedgerContext | null) {
  if (!context || context.financeMode !== 'server-v2' || !context.activatedAt) return 'نظام التوثيق المالي الآمن غير مفعّل أو تاريخه غير متاح؛ لا يمكن إثبات اكتمال التاريخ المالي.';
  if (range.mode === 'all' || range.from <= ledgerDateKey(context.activatedAt)) return 'الفترة تشمل تاريخاً قبل التفعيل أو يوم التفعيل؛ قد تنقصها دفعات أو ردود موثقة. لا تُستنتج المبالغ الناقصة.';
  return 'الفترة بعد تفعيل النظام الآمن. التقرير يعرض الدفعات وردود المبالغ المسجلة فقط، وليس كشف حساب أو رصيداً للصندوق أو البنك.';
}
export type LedgerRecord = MovementRecord | TenderRecord;
export function appendLedgerPage<T extends { id: string }>(previous: readonly T[], next: readonly T[]): T[] {
  const keys = new Set(previous.map(row=>row.id));
  const result = [...previous];
  for (const row of next) {
    if (keys.has(row.id)) throw new Error('تكررت صفحة من السجل؛ أعد تحميل التقرير.');
    keys.add(row.id); result.push(row);
  }
  return result;
}
export function sortLoadedLedger<T extends LedgerRecord>(records: readonly T[]): T[] { return [...records].sort((a,b)=>(b.date?.getTime()??-Infinity)-(a.date?.getTime()??-Infinity)||a.id.localeCompare(b.id)); }
const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[أإآ]/g,'ا').replace(/[\u064B-\u065F]/g,'').trim();
function contains(query: string, ...values: string[]) { const term=normalize(query); return !term || values.some(value=>normalize(value).includes(term)); }
export function filterMovements(records: readonly MovementRecord[], filter: { query: string; warehouse: string; type: MovementType | 'all' }) {
  return records.filter(row=>(filter.type==='all'||row.movementType===filter.type)
    &&contains(filter.warehouse,row.warehouseLabel,row.warehouseId)
    &&contains(filter.query,row.productLabel,row.productSku,row.productId,row.warehouseLabel,row.warehouseId,row.referenceId,row.note,row.documentId,row.creditNoteId));
}
export function filterTenders(records: readonly TenderRecord[], filter: { query: string; method: TenderMethod | 'all'; direction: TenderRecord['direction'] | 'all' }) {
  return records.filter(row=>(filter.method==='all'||row.method===filter.method)&&(filter.direction==='all'||row.direction===filter.direction)
    &&contains(filter.query,row.invoiceNumber,row.saleId,row.creditNumber,row.creditNoteId,row.documentId));
}
