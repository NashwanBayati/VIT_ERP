// Presentation-only audit projections. No writes, inferred stock opening
// balances, guessed tender, or refund amounts derived from invoices.
export type LedgerKind = 'movement' | 'tender';
export type LedgerSource = 'inventoryMovements' | 'payments' | 'refunds' | 'supplierPayments' | 'supplierRefunds' | 'supplierPaymentCorrections';
export type LedgerRange = { mode: 'all' } | { mode: 'period'; from: string; to: string };
export type LedgerCursor = { scope: string; source: LedgerSource; lastId: string; lastCreatedAt?: unknown };
export type LedgerIdentity = { companyId: string; userId: string; kind: LedgerKind; range: LedgerRange; includeSupplierPayments?:boolean };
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
  return JSON.stringify([identity.companyId, identity.userId, identity.kind, validateLedgerRange(identity.range), !!identity.includeSupplierPayments]);
}
export function sourcesFor(kind: LedgerKind,includeSupplierPayments=false): readonly LedgerSource[] { return kind === 'movement' ? ['inventoryMovements'] : includeSupplierPayments?['payments','refunds','supplierPayments','supplierRefunds','supplierPaymentCorrections']:['payments','refunds']; }
export function assertLedgerCursor(identity: LedgerIdentity, source: LedgerSource, cursor?: LedgerCursor | null) {
  if (!sourcesFor(identity.kind,identity.includeSupplierPayments).includes(source)) throw new Error('مصدر السجل غير متاح.');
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
  sale: 'بيع', return: 'إرجاع بيع (مخزون)', adjustment: 'تسوية مخزون', purchase: 'شراء / استلام', purchase_receipt: 'استلام بضاعة', purchase_receipt_reversal:'عكس استلام بضاعة', supplier_return:'إرجاع بضاعة مفوترة للمورد',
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
  const signConflict = quantity !== null && ((['sale','transfer_out','purchase_receipt_reversal','supplier_return'].includes(movementType) && quantity > 0) || (['purchase','purchase_receipt','return','transfer_in'].includes(movementType) && quantity < 0));
  // Before/after only when actually stored and internally consistent. Never
  // reconstruct historical balances from today’s warehouseStock or movements.
  const balanceConflict = beforeQuantity !== null && afterQuantity !== null && quantity !== null && afterQuantity - beforeQuantity !== quantity;
  return { id:`inventoryMovements:${id}`, source:'inventoryMovements', documentId:id,date,movementType,storedType,productId,warehouseId,
    productLabel:'',productSku:'',warehouseLabel:'',quantity,beforeQuantity:balanceConflict?null:beforeQuantity,afterQuantity:balanceConflict?null:afterQuantity,
    referenceId:idValue(data.referenceId),referenceType:text(data.referenceType),creditNoteId:idValue(data.creditNoteId),note:text(data.note),createdBy:idValue(data.createdBy),requestId:idValue(data.requestId),
    incomplete: !date || !productId || !warehouseId || quantity === null || movementType === 'unknown' || signConflict || balanceConflict };
}
// Only trusted stock operations contain matching request ID and before/after
// snapshots. Legacy transfer labels alone are not evidence of a linked document.
export function linkedStockOperationId(row:MovementRecord,admin:boolean):string|null {
  if(!admin||row.incomplete||row.quantity===null||row.quantity===0||row.referenceId!==row.requestId||! /^[A-Za-z0-9_-]{16,150}$/.test(row.referenceId)||row.beforeQuantity===null||row.afterQuantity===null)return null;
  if(row.referenceType==='transfer'&&(row.movementType==='transfer_in'||row.movementType==='transfer_out'))return row.referenceId;
  if(row.referenceType==='count'&&row.movementType==='count_adjustment')return row.referenceId;
  return null;
}
export function linkedProcurementDocument(row:MovementRecord,admin:boolean):{kind:'receipt'|'reversal'|'credit';id:string}|null {
  if(!admin||row.incomplete||row.quantity===null||row.quantity===0||row.referenceId!==row.requestId||! /^[A-Za-z0-9_-]{16,150}$/.test(row.referenceId)||row.beforeQuantity===null||row.afterQuantity===null)return null;
  if(row.referenceType==='purchase_receipt'&&row.movementType==='purchase_receipt')return {kind:'receipt',id:row.referenceId};
  if(row.referenceType==='purchase_receipt_reversal'&&row.movementType==='purchase_receipt_reversal')return {kind:'reversal',id:row.referenceId};
  if(row.referenceType==='supplier_return'&&row.movementType==='supplier_return')return {kind:'credit',id:row.referenceId};
  return null;
}
export type TenderMethod = 'cash' | 'transfer' | 'unknown';
export type TenderRecord = {
  id: string; source: Exclude<LedgerSource,'inventoryMovements'>; documentId: string; date: Date | null; amount: number | null;
  method: TenderMethod; verification: 'documented' | 'legacy' | 'unverified' | 'corrected' | 'noncashCorrection'; direction: 'receipt' | 'refund' | 'supplierPayment' | 'supplierRefund' | 'paymentCorrection';
  origin: 'initial' | 'collection' | 'supplier_payment' | 'supplier_refund' | 'supplier_payment_correction' | 'unknown'; supplierInvoiceId:string; supplierId:string; supplierName:string; vendorInvoiceNumber:string; invoiceNumber: string; saleId: string; creditNumber: string; creditNoteId: string; createdBy: string; requestId: string; originalPaymentId:string; businessDate:string; reason:string;
};
export function decodeTender(source: TenderRecord['source'], id: string, data: Record<string, unknown>,companyId?:string): TenderRecord {
  const date = observedLedgerDate(data.createdAt), amount = positiveAmount(data.amount) ? data.amount : null;
  const saleId = idValue(data.saleId), creditNoteId = idValue(data.creditNoteId), creditNumber = text(data.creditNumber), invoiceNumber = text(data.invoiceNumber), createdBy = idValue(data.createdBy), requestId = idValue(data.requestId);
  const origin: TenderRecord['origin'] = data.origin === 'initial' || data.origin === 'collection' || data.origin==='supplier_payment'||data.origin==='supplier_refund'||data.origin==='supplier_payment_correction' ? data.origin : 'unknown';
  const payment=source==='supplierPayments',supplierRefund=source==='supplierRefunds',correction=source==='supplierPaymentCorrections',supplier=payment||supplierRefund||correction;
  const supplierInvoiceId=idValue(payment?data.supplierInvoiceId:data.invoiceId),supplierId=idValue(data.supplierId),supplierName=text(data.supplierName),vendorInvoiceNumber=text(data.vendorInvoiceNumber),originalPaymentId=idValue(data.paymentId);
  const businessDate=text(supplierRefund?data.actualDate:correction?data.correctionDate:undefined),reason=text(data.reason);
  const properDirection = payment?data.direction==='supplier':supplierRefund?data.direction==='supplier_refund':correction?data.direction==='supplier_payment_correction':source === 'payments' ? data.direction === 'customer' : data.direction === 'refund';
  const validMethod = data.method === 'cash' || data.method === 'transfer';
  const supplierLinked=!!idValue(data.companyId)&&(!companyId||data.companyId===companyId)&&!!supplierInvoiceId&&!!supplierId&&!!supplierName&&!!vendorInvoiceNumber&&!!invoiceNumber;
  const linked = supplier?supplierLinked&&(payment?origin==='supplier_payment'&&data.confirmedActual===true:supplierRefund?origin==='supplier_refund'&&data.confirmedActual===true&&validCivilDay(businessDate)&&!!reason:origin==='supplier_payment_correction'&&data.confirmedErroneousRecord===true&&data.actualMoneyReceived===false&&originalPaymentId===id&&!!observedLedgerDate(data.originalPostedAt)&&validCivilDay(businessDate)&&!!reason):!!saleId && !!invoiceNumber && (source === 'payments' ? origin === 'initial'||origin==='collection' : !!creditNoteId && !!creditNumber);
  const documented = data.financeVersion === 2 && !!date && amount !== null && properDirection && validMethod && linked && !!createdBy && !!requestId;
  const legacy = source === 'payments' && (data.financeVersion === undefined || data.financeVersion === 1) && properDirection && !!date && amount !== null && !!saleId;
  return { id:`${source}:${id}`,source,documentId:id,date,amount,method:documented ? data.method as 'cash' | 'transfer' : 'unknown',
    verification:documented?(correction?'noncashCorrection':'documented'):legacy?'legacy':'unverified',direction:payment?'supplierPayment':supplierRefund?'supplierRefund':correction?'paymentCorrection':source==='payments'?'receipt':'refund',origin,invoiceNumber,saleId,creditNumber,creditNoteId,supplierInvoiceId,supplierId,supplierName,vendorInvoiceNumber,createdBy,requestId,originalPaymentId,businessDate,reason };
}
function samePostedAt(left:unknown,right:unknown):boolean {
  const a=observedLedgerDate(left),b=observedLedgerDate(right);
  if(!a||!b||a.getTime()!==b.getTime())return false;
  const parts=(value:unknown)=>value&&typeof value==='object'&&'seconds' in value&&'nanoseconds' in value?[value.seconds,value.nanoseconds]:null;
  const x=parts(left),y=parts(right);
  return x&&y?x[0]===y[0]&&x[1]===y[1]:!x&&!y;
}
// Check the exact original/correction pairing independent of a report's date
// range or loaded pages. A correction is never money received. A malformed
// pairing fails closed rather than counting a disputed original as actual cash.
export function verifiesPaymentCorrection(paymentId:string,payment:Record<string,unknown>,correction:Record<string,unknown>,companyId:string):boolean {
  const original=decodeTender('supplierPayments',paymentId,payment,companyId),replacement=decodeTender('supplierPaymentCorrections',paymentId,correction,companyId);
  return original.verification==='documented'&&replacement.verification==='noncashCorrection'&&replacement.originalPaymentId===paymentId&&original.supplierInvoiceId===replacement.supplierInvoiceId&&original.supplierId===replacement.supplierId&&original.invoiceNumber===replacement.invoiceNumber&&original.vendorInvoiceNumber===replacement.vendorInvoiceNumber&&original.amount===replacement.amount&&original.method===replacement.method&&samePostedAt(payment.createdAt,correction.originalPostedAt)&&!!replacement.date&&!!original.date&&replacement.date>=original.date;
}
export function projectSupplierPayment(paymentId:string,payment:Record<string,unknown>,correction:Record<string,unknown>|null,companyId:string):TenderRecord {
  const original=decodeTender('supplierPayments',paymentId,payment,companyId);
  if(!correction)return original;
  return verifiesPaymentCorrection(paymentId,payment,correction,companyId)?{...original,verification:'corrected',originalPaymentId:paymentId,businessDate:text(correction.correctionDate),reason:text(correction.reason)}:{...original,verification:'unverified',method:'unknown'};
}
export function projectSupplierPaymentCorrection(id:string,correction:Record<string,unknown>,payment:Record<string,unknown>|null,companyId:string):TenderRecord {
  const decoded=decodeTender('supplierPaymentCorrections',id,correction,companyId);
  return payment&&verifiesPaymentCorrection(id,payment,correction,companyId)?decoded:{...decoded,verification:'unverified',method:'unknown'};
}
export function linkedSupplierPaymentId(row:TenderRecord,admin:boolean):string|null {return admin&&row.source==='supplierPayments'&&(row.verification==='documented'||row.verification==='corrected')&&/^[A-Za-z0-9_-]{16,150}$/.test(row.documentId)?row.documentId:null;}
export function linkedSupplierCorrection(row:TenderRecord,admin:boolean):{kind:'refund'|'paymentCorrection';id:string}|null {
  if(!admin||! /^[A-Za-z0-9_-]{16,150}$/.test(row.documentId))return null;
  if(row.source==='supplierRefunds'&&row.verification==='documented')return {kind:'refund',id:row.documentId};
  if(row.source==='supplierPaymentCorrections'&&row.verification==='noncashCorrection')return {kind:'paymentCorrection',id:row.documentId};
  return null;
}
export function tenderMethodLabel(method: TenderMethod) { return method === 'cash' ? 'نقدي' : method === 'transfer' ? 'تحويل' : 'غير موثقة'; }
export function tenderVerificationLabel(row: TenderRecord) { return row.verification === 'documented' ? 'مسجلة بطريقة موثقة' : row.verification === 'legacy' ? 'قبض قديم — طريقة غير موثقة' : row.verification==='corrected'?'قيد دفعة خاطئ مصحح — مستبعد من المدفوع الفعلي':row.verification==='noncashCorrection'?'تصحيح قيد موثق — ليس حركة مالية فعلية':'سجل غير مكتمل التوثيق'; }
export type TenderSummary = { cashReceived: number; cashRefunded: number; transferReceived: number; transferRefunded: number; supplierCashPaid:number; supplierTransferPaid:number; supplierCashRefunded:number; supplierTransferRefunded:number; correctedPaymentCount:number; noncashCorrectionCount:number; legacyReceived: number; documentedCount: number; legacyCount: number; unverifiedCount: number; overflow: boolean };
export function summarizeTender(records: readonly TenderRecord[]): TenderSummary {
  const s: TenderSummary = { cashReceived:0,cashRefunded:0,transferReceived:0,transferRefunded:0,supplierCashPaid:0,supplierTransferPaid:0,supplierCashRefunded:0,supplierTransferRefunded:0,correctedPaymentCount:0,noncashCorrectionCount:0,legacyReceived:0,documentedCount:0,legacyCount:0,unverifiedCount:0,overflow:false };
  const seen = new Set<string>();
  for (const row of records) {
    if (seen.has(row.id)) { s.overflow = true; continue; }
    seen.add(row.id);
    if (row.verification === 'legacy' && row.direction === 'receipt' && row.amount !== null) {
      s.legacyCount++; s.legacyReceived += row.amount; continue;
    }
    if(row.verification==='corrected'&&row.direction==='supplierPayment'){s.correctedPaymentCount++;continue;}
    if(row.verification==='noncashCorrection'&&row.direction==='paymentCorrection'){s.noncashCorrectionCount++;continue;}
    if (row.verification !== 'documented' || row.amount === null || row.method === 'unknown'||row.direction==='paymentCorrection') { s.unverifiedCount++; continue; }
    s.documentedCount++;
    if(row.direction==='supplierPayment'){if(row.method==='cash')s.supplierCashPaid+=row.amount;else s.supplierTransferPaid+=row.amount;continue;}
    if(row.direction==='supplierRefund'){if(row.method==='cash')s.supplierCashRefunded+=row.amount;else s.supplierTransferRefunded+=row.amount;continue;}
    if (row.method === 'cash') { if (row.direction === 'receipt') s.cashReceived += row.amount; else s.cashRefunded += row.amount; }
    else { if (row.direction === 'receipt') s.transferReceived += row.amount; else s.transferRefunded += row.amount; }
  }
  s.overflow ||= [s.cashReceived,s.cashRefunded,s.transferReceived,s.transferRefunded,s.supplierCashPaid,s.supplierTransferPaid,s.supplierCashRefunded,s.supplierTransferRefunded,s.legacyReceived].some(value=>!Number.isSafeInteger(value));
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
    &&contains(filter.query,row.invoiceNumber,row.saleId,row.creditNumber,row.creditNoteId,row.documentId,row.supplierInvoiceId,row.supplierId,row.supplierName,row.vendorInvoiceNumber,row.originalPaymentId,row.reason));
}
