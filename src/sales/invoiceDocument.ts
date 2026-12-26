// A presentation-only invoice projection. Amounts and historical names come
// from the persisted sale; this module never calculates or posts a sale.
export type InvoicePaper = 'a4' | '58' | '80';
export type InvoiceDocumentKind = 'sale' | 'credit';
export type InvoiceSellerIdentity = {
  name: string;
  logoUrl?: string;
  // These are dedicated public invoice fields only, never private profile data.
  publicAddress?: string;
  publicPhone?: string;
};
export type InvoiceCreditNote = {
  id: string;
  saleId: string;
  invoiceNumber: string;
  creditNumber: string;
  total: number;
  receivableCancelled: number;
  refundDue: number;
  refundedAmount: number;
  refundStatus: 'not_required' | 'pending' | 'partial' | 'completed';
  createdAt?: Date;
};
export type InvoiceDocumentRecord = {
  id: string;
  invoiceNumber: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  invoiceDate?: Date;
  createdAt?: Date;
  dueDate?: Date;
  warehouseName?: string;
  items: readonly {
    productId?: string;
    productName: string;
    unit: string;
    quantity: number;
    unitPrice: number;
    discount: number;
    total: number;
    // Deliberately do not expose cost, margin or internal warehouse allocation.
  }[];
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  paymentMethod?: 'cash' | 'transfer' | 'debt';
  note?: string;
  status: 'posted' | 'returned' | 'cancelled' | 'draft';
  queuedOffline?: boolean;
  initialPaidAmount?: number;
  cashAmount?: number;
  transferAmount?: number;
  sellerIdentity?: InvoiceSellerIdentity;
  creditNote?: InvoiceCreditNote;
};

const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit',
});
const amount = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const money = (v: unknown) => amount(v) ? fmt.format(v) : 'غير متاح';
const dateText = (date: Date | undefined) => date instanceof Date && Number.isFinite(date.getTime())
  ? dateFormatter.format(date) : 'غير متاح';
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';

export function escapeInvoiceHtml(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char] ?? char);
}
function receiptLogo(url: unknown) {
  if (typeof url !== 'string' || url.length > 2000) return '';
  try {
    const parsed = new URL(url);
    // Seller's configured HTTPS logo only. No credentials, JS or arbitrary files.
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : '';
  } catch { return ''; }
}

export function customerDocumentName(invoice: Pick<InvoiceDocumentRecord, 'customerId' | 'customerName'>): string {
  const name = str(invoice.customerName);
  if (!invoice.customerId && /^(?:زبون\s+نقدي|عميل\s+نقدي|بدون\s+عميل(?:\s+مسجل)?|بدون\s+زبون|بيع\s+نقدي)$/u.test(name)) return 'بدون عميل مسجل';
  return name || (invoice.customerId ? 'اسم العميل غير متاح' : 'بدون عميل مسجل');
}
export function isTemporaryInvoice(invoice: InvoiceDocumentRecord) {
  return invoice.queuedOffline === true || invoice.status === 'draft' || /^TMP-/i.test(invoice.invoiceNumber);
}
export function linkedCreditNote(invoice: InvoiceDocumentRecord): InvoiceCreditNote | undefined {
  const c = invoice.creditNote;
  if (!c || invoice.status !== 'returned' || !str(c.id) || !str(c.creditNumber)
      || c.saleId !== invoice.id || c.invoiceNumber !== invoice.invoiceNumber
      || !amount(c.total) || !amount(c.receivableCancelled) || !amount(c.refundDue) || !amount(c.refundedAmount)
      || c.refundedAmount > c.refundDue || c.receivableCancelled + c.refundDue !== c.total
      || c.total !== invoice.total || !['not_required', 'pending', 'partial', 'completed'].includes(c.refundStatus)) return undefined;
  // Never claim a refund status inconsistent with recorded amounts.
  const expected = c.refundDue === 0 ? 'not_required' : c.refundedAmount === 0 ? 'pending'
    : c.refundedAmount === c.refundDue ? 'completed' : 'partial';
  return c.refundStatus === expected ? c : undefined;
}
function methodLabel(value: InvoiceDocumentRecord['paymentMethod']) {
  return value === 'cash' ? 'نقدي' : value === 'transfer' ? 'تحويل' : value === 'debt' ? 'آجل (دين)' : 'غير محددة';
}
function sellerFor(invoice: InvoiceDocumentRecord, current?: InvoiceSellerIdentity) {
  const snapshot = invoice.sellerIdentity;
  const historical = !!str(snapshot?.name);
  const seller = historical ? snapshot : current;
  return {
    name: str(seller?.name) || 'البائع غير محدد',
    logo: receiptLogo(seller?.logoUrl),
    // Only explicit dedicated public billing fields. No customer/recovery phone.
    address: str(seller?.publicAddress),
    phone: str(seller?.publicPhone),
    historical,
    hasSeller: !!str(seller?.name),
  };
}

export function invoiceAmounts(invoice: InvoiceDocumentRecord) {
  let lineDiscount = 0, gross = 0, net = 0;
  let complete = invoice.items.length > 0;
  for (const row of invoice.items) {
    const rowGross = row.quantity * row.unitPrice;
    if (![row.quantity, row.unitPrice, row.discount, row.total, rowGross].every(amount)
        || row.quantity === 0 || row.discount > rowGross || rowGross - row.discount !== row.total) {
      complete = false;
      continue;
    }
    lineDiscount += row.discount; gross += rowGross; net += row.total;
  }
  const summaryValid = [invoice.subtotal, invoice.discount, invoice.total, invoice.paidAmount, invoice.remainingAmount].every(amount)
    && invoice.subtotal - invoice.discount === invoice.total;
  const splitValid = complete && summaryValid && [lineDiscount, gross, net].every(amount)
    && gross === invoice.subtotal && lineDiscount <= invoice.discount && net - (invoice.discount - lineDiscount) === invoice.total;
  // A returned/cancelled document may contain the original or the subsequent
  // recorded balance. Never reconstruct receivable or paid amounts from it.
  const settlementValid = invoice.status !== 'posted' || (summaryValid && invoice.paidAmount + invoice.remainingAmount === invoice.total);
  return { splitValid, warning: !splitValid || !settlementValid, lineDiscount: splitValid ? lineDiscount : undefined,
    invoiceDiscount: splitValid ? invoice.discount - lineDiscount : undefined };
}

export function invoicePaperProfile(paper: InvoicePaper, invoice: InvoiceDocumentRecord) {
  if (paper === 'a4') return { widthMm: 210, heightMm: 297, marginMm: 12, widthPt: Math.round(210 * 72 / 25.4), heightPt: Math.round(297 * 72 / 25.4) };
  const widthMm = paper === '58' ? 58 : 80;
  // Continuous roll: longer records get additional configured page height;
  // very long invoices can still paginate. Use conservative wrapped text lengths.
  const charactersPerLine = paper === '58' ? 17 : 26;
  const wrap = (text: unknown) => Math.max(1, Math.ceil(str(text).length / charactersPerLine));
  const wrappedRows = invoice.items.reduce((sum, item) => sum + wrap(item.productName) + wrap(item.unit), 0);
  const wrapMetadata = wrap(invoice.customerName) + wrap(invoice.sellerIdentity?.name) + wrap(invoice.note);
  const heightMm = Math.min(800, Math.max(180, 130 + wrappedRows * 6 + invoice.items.length * 11 + wrapMetadata * 5 + (linkedCreditNote(invoice) ? 75 : 0)));
  return { widthMm, heightMm, marginMm: 3, widthPt: Math.round(widthMm * 72 / 25.4), heightPt: Math.round(heightMm * 72 / 25.4) };
}

function stateLabel(invoice: InvoiceDocumentRecord) {
  if (isTemporaryInvoice(invoice)) return 'مسودة مؤقتة — غير مرحّلة';
  if (invoice.status === 'returned') return 'مرتجعة — غير قابلة للتحصيل';
  if (invoice.status === 'cancelled') return 'ملغاة — غير قابلة للتحصيل';
  return 'مرحّلة';
}
function stateNotice(invoice: InvoiceDocumentRecord) {
  if (isTemporaryInvoice(invoice)) return 'مستند مؤقت فقط؛ لا يثبت دفعاً نهائياً أو خصماً للمخزون. انتظر الرقم النهائي بعد المزامنة.';
  if (invoice.status === 'returned') return linkedCreditNote(invoice)
    ? 'الفاتورة الأصلية مرتجعة ولا تُستخدم للتحصيل. راجع إشعار الإرجاع المرتبط لتفاصيل التسوية.'
    : 'الفاتورة مرتجعة ولا تُستخدم للتحصيل. حالة ردّ المبلغ غير موثقة في هذا السجل؛ لا يُعد إثباتاً للاسترداد.';
  if (invoice.status === 'cancelled') return 'مستند ملغى محفوظ للرجوع إليه فقط؛ لا يُستخدم للتحصيل.';
  return '';
}
const textValue = (value: string) => escapeInvoiceHtml(value || 'غير متاح');
const numeric = (value: unknown) => `<bdi dir="ltr">${escapeInvoiceHtml(money(value))}</bdi>`;
const dateValue = (date: Date | undefined) => `<bdi dir="ltr">${escapeInvoiceHtml(dateText(date))}</bdi>`;
const code = (v: string) => `<bdi dir="ltr">${textValue(v)}</bdi>`;
const entry = (label: string, value: string) => `<div class="meta-entry"><span>${escapeInvoiceHtml(label)}</span><strong>${value}</strong></div>`;
const sumLine = (label: string, value: unknown, cls = '') => `<div class="sum-line ${cls}"><span>${escapeInvoiceHtml(label)}</span><strong>${numeric(value)}</strong></div>`;

function discountSummary(invoice: InvoiceDocumentRecord) {
  const analysis = invoiceAmounts(invoice);
  return sumLine('المجموع قبل الخصم', invoice.subtotal) + (analysis.splitValid
    ? sumLine('خصم الأصناف', analysis.lineDiscount) + sumLine('خصم الفاتورة', analysis.invoiceDiscount)
    : sumLine('إجمالي الخصم المسجل', invoice.discount));
}
function settlement(invoice: InvoiceDocumentRecord) {
  const nonPayable = invoice.status === 'returned' || invoice.status === 'cancelled';
  const draft = isTemporaryInvoice(invoice);
  return sumLine(nonPayable ? 'الإجمالي الأصلي' : 'الإجمالي', invoice.total, 'grand')
    + (!draft && amount(invoice.initialPaidAmount) && invoice.initialPaidAmount <= invoice.paidAmount && invoice.initialPaidAmount !== invoice.paidAmount ? sumLine('المدفوع عند الإصدار', invoice.initialPaidAmount) : '')
    + sumLine(draft ? 'المبلغ المدخل (مؤقت)' : nonPayable ? 'المدفوع المسجل' : 'المدفوع حتى الآن', invoice.paidAmount, 'paid')
    + sumLine(draft || nonPayable ? 'الرصيد المسجل (غير مستحق بهذا المستند)' : 'المتبقي للتحصيل', invoice.remainingAmount, 'remaining');
}
function creditSummary(c: InvoiceCreditNote) {
  const refund = c.refundStatus === 'not_required' ? 'لا يوجد مبلغ مدفوع للاسترداد' : c.refundStatus === 'completed'
    ? 'مكتمل حسب دفعات ردّ المبلغ المسجلة' : c.refundStatus === 'partial' ? 'ردّ جزئي مسجل' : 'بانتظار ردّ المبلغ';
  return sumLine('المبلغ المعاد (إشعار دائن)', c.total, 'grand') + sumLine('الدين الملغى', c.receivableCancelled)
    + sumLine('المبلغ الواجب ردّه', c.refundDue) + sumLine('المبلغ المسترد المسجل', c.refundedAmount)
    + sumLine('المتبقي للردّ', c.refundDue - c.refundedAmount, 'remaining')
    + `<p class="notice">${escapeInvoiceHtml(refund)}</p>`;
}

function styles(paper: InvoicePaper, profile: ReturnType<typeof invoicePaperProfile>) {
  const a4 = paper === 'a4';
  return `
    @page {size:${a4 ? 'A4 portrait' : `${profile.widthMm}mm ${profile.heightMm}mm`};margin:${profile.marginMm}mm;${a4 ? '@bottom-center {content: "VIT ERP | " counter(page) " / " counter(pages); font-size:9pt; color:#5b6b7b;}' : ''}}
    *{box-sizing:border-box} html{color:#172d40;background:#eef3f8;font-family:Arial,'Noto Sans Arabic','DejaVu Sans',sans-serif;line-height:1.55;-webkit-text-size-adjust:100%}
    body{margin:0;min-width:0} bdi[dir="ltr"]{display:inline-block;direction:ltr;unicode-bidi:isolate} .sheet{background:#fff;margin:12px auto;max-width:${a4 ? '210mm' : `${profile.widthMm}mm`};padding:${a4 ? '12mm' : '3mm'};min-width:0;overflow-wrap:anywhere;box-shadow:0 6px 26px #223a5114}
    .toolbar{position:sticky;top:0;z-index:2;background:#183551;color:white;padding:10px 14px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px}
    .toolbar button{font:inherit;border:1px solid #fff;background:white;color:#183551;border-radius:6px;padding:8px 13px;font-weight:bold;cursor:pointer;min-height:44px}
    .toolbar p{margin:0;flex:1;min-width:180px}.brand{display:flex;align-items:center;gap:10px;min-width:0}.logo{max-width:36mm;max-height:17mm;object-fit:contain;display:block}.brand-name{margin:0;color:#183551;font-size:21pt;line-height:1.35}.seller-info{font-size:10pt;color:#586b7c;white-space:pre-wrap}
    .header{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;border-top:4px solid #183551;border-bottom:1px solid #183551;padding:15px 0;margin-bottom:16px;break-inside:avoid}.document-id{flex-shrink:0;text-align:left}.document-id h1{font-size:17pt;margin:0;color:#183551}.document-id strong{font-size:17pt;color:#2464a7;display:block}.document-id .status{font-size:9pt;margin-top:3px;display:block}
    .meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 20px;background:#f1f5f8;padding:12px;border:1px solid #dfe7ed;border-radius:7px;margin:12px 0;break-inside:avoid}.meta-entry{display:flex;flex-direction:column;min-width:0;gap:2px}.meta-entry span{font-size:9pt;color:#586b7c}.meta-entry strong{font-size:11pt;color:#172d40}
    .notice{font-size:10pt;border:1px solid #90600b;border-right:4px solid #90600b;color:#503b10;background:#fff9e6;padding:8px;margin:10px 0;break-inside:avoid}.identity-note{font-size:9pt;color:#586b7c;margin:0 0 8px}
    table{width:100%;border-collapse:collapse;table-layout:fixed;margin:14px 0;direction:rtl;font-size:10pt} thead{display:table-header-group} tbody{display:table-row-group} tr{break-inside:avoid;page-break-inside:avoid} th{background:#183551;color:#fff;text-align:right;font-size:9.5pt;padding:8px 6px} td{border-bottom:1px solid #dfe7ed;text-align:right;vertical-align:top;padding:9px 6px;overflow-wrap:anywhere} td.number,th.number{text-align:left} td.product{font-weight:bold} .a4-row:nth-child(even){background:#f7f9fb}
    .totals{max-width:94mm;margin:17px 0 0 auto;direction:rtl;break-inside:avoid}.sum-line{display:flex;gap:10px;justify-content:space-between;align-items:flex-start;border-bottom:1px solid #dfe7ed;padding:6px 8px;font-size:11pt}.sum-line span{min-width:0}.sum-line strong{text-align:left;white-space:nowrap;flex-shrink:0}.sum-line.grand{background:#183551;color:white;font-size:15pt;border-radius:5px;font-weight:bold;padding:10px 8px;margin-top:6px}.sum-line.paid{font-weight:bold;color:#276942}.sum-line.remaining{font-weight:bold;color:#8b5000}
    .note{border-top:1px solid #dfe7ed;margin-top:14px;padding-top:8px;font-size:10pt;white-space:pre-wrap;overflow-wrap:anywhere;break-inside:avoid}.footer{border-top:1px solid #dfe7ed;padding-top:12px;margin:22px 0 0;display:flex;justify-content:space-between;font-size:10pt;color:#586b7c;break-inside:avoid}.footer strong{color:#183551}.credit-link{margin-top:8px;font-size:10pt}.receipt-item{border-bottom:1px dashed #555;padding:6px 0;break-inside:avoid;page-break-inside:avoid}.receipt-item strong{display:block;overflow-wrap:anywhere}.receipt-item .line{display:flex;justify-content:space-between;gap:3px;align-items:flex-start;font-size:9pt}.receipt-item .line bdi{flex-shrink:0}.currency{font-size:10pt;color:#586b7c}
    ${a4 ? '' : `html{color:#111}.sheet *{color:#111!important}.sheet{font-size:10pt;line-height:1.45;color:#111}.header{display:block;text-align:center;border-top:0;border-bottom:1px dashed #111;margin-bottom:6px;padding:4px 0 7px}.brand{display:block;text-align:center}.brand-name{font-size:13pt;color:#111}.logo{max-width:22mm;max-height:13mm;margin:0 auto 4px;filter:grayscale(100%)}.seller-info{font-size:8.5pt;color:#111}.document-id{text-align:center}.document-id h1{font-size:10.5pt;margin:4px 0;color:#111}.document-id strong{font-size:12pt;color:#111}.document-id .status{color:#111}.meta{display:block;background:transparent;border:0;border-bottom:1px dashed #111;border-radius:0;padding:4px 0;margin:6px 0}.meta-entry{display:flex;flex-direction:row;justify-content:space-between;gap:5px;margin:3px 0}.meta-entry span{color:#111;font-size:9pt}.meta-entry strong{font-size:9.5pt;text-align:left}.notice{font-size:8.5pt;background:white;color:#111;border-color:#111;padding:5px;margin:7px 0}.identity-note{font-size:8pt;color:#111}.totals{max-width:none;margin:7px 0 0}.sum-line{font-size:9.5pt;color:#111;padding:3px 0;border-bottom:0}.sum-line.grand{color:#111;background:white;border-top:1px dashed #111;border-bottom:1px dashed #111;border-radius:0;font-size:12.5pt;padding:6px 0}.sum-line.paid,.sum-line.remaining,.currency{color:#111}.note{border-top:1px dashed #111;font-size:9pt;margin-top:8px}.footer{display:block;text-align:center;border-top:1px dashed #111;margin-top:9px;font-size:9pt;color:#111}.footer strong{display:block;color:#111}.credit-link{font-size:9pt}.receipt-item strong{font-size:10pt}`}
    @media screen and (max-width:620px){.sheet{margin:6px auto;max-width:100%;padding:${a4 ? '14px' : '3mm'};box-shadow:none}.header{${a4 ? 'flex-wrap:wrap;gap:8px' : ''}}.brand-name{${a4 ? 'font-size:17pt' : ''}}.document-id{${a4 ? 'text-align:right' : ''}} th,td{${a4 ? 'padding:5px 3px;font-size:8pt' : ''}} .meta{gap:7px 10px}.toolbar p{font-size:12px}.sheet[data-paper="58"]{max-width:58mm}.sheet[data-paper="80"]{max-width:80mm}}
    @media print{html,body{background:white!important;color:#111;margin:0;padding:0}.toolbar{display:none!important}.sheet{margin:0;padding:0;max-width:none;width:auto;box-shadow:none;overflow:visible}.header{break-inside:avoid}.meta,.totals{break-inside:avoid} th{-webkit-print-color-adjust:exact;print-color-adjust:exact}.sum-line.grand{-webkit-print-color-adjust:exact;print-color-adjust:exact}.${a4 ? 'a4-row:nth-child(even){background:#f7f9fb;-webkit-print-color-adjust:exact;print-color-adjust:exact}' : 'receipt-item{break-inside:avoid}'}}
  `;
}

export function renderInvoiceHtml(invoice: InvoiceDocumentRecord, paper: InvoicePaper = 'a4', currentSeller?: InvoiceSellerIdentity, kind: InvoiceDocumentKind = 'sale', preview = false): string {
  const credit = kind === 'credit' ? linkedCreditNote(invoice) : undefined;
  if (kind === 'credit' && !credit) throw new Error('No verified linked credit document');
  const seller = sellerFor(invoice, currentSeller);
  const profile = invoicePaperProfile(paper, invoice);
  const docTitle = credit ? 'إشعار دائن — إرجاع بيع' : isTemporaryInvoice(invoice) ? 'مسودة فاتورة بيع' : invoice.status === 'cancelled' ? 'فاتورة بيع ملغاة' : invoice.status === 'returned' ? 'فاتورة البيع الأصلية (مرتجعة)' : 'فاتورة بيع';
  const docNumber = credit?.creditNumber ?? invoice.invoiceNumber;
  const date = credit ? credit.createdAt : (invoice.invoiceDate ?? invoice.createdAt);
  const notice = credit ? 'إشعار دائن مرتبط بالفاتورة الأصلية. لا يعد إيصال ردّ نقدي إلا بالمبلغ المسترد المسجل أدناه.' : stateNotice(invoice);
  const originalRef = credit ? entry('الفاتورة الأصلية', code(invoice.invoiceNumber)) : '';
  const lineRows = invoice.items.map((row, i) => paper === 'a4' ? `<tr class="a4-row"><td>${i + 1}</td><td class="product">${textValue(row.productName)}</td><td class="number">${numeric(row.quantity)} ${textValue(row.unit)}</td><td class="number">${numeric(row.unitPrice)}</td><td class="number">${numeric(row.discount)}</td><td class="number">${numeric(row.total)}</td></tr>`
    : `<div class="receipt-item"><strong>${textValue(row.productName)}</strong><div class="line"><span>${numeric(row.quantity)} ${textValue(row.unit)} × ${numeric(row.unitPrice)}${row.discount > 0 ? ` − ${numeric(row.discount)}` : ''}</span><b>${numeric(row.total)}</b></div></div>`).join('');
  const rows = paper === 'a4' ? `<table aria-label="الأصناف"><colgroup><col style="width:5%"><col style="width:33%"><col style="width:17%"><col style="width:15%"><col style="width:14%"><col style="width:16%"></colgroup><thead><tr><th>#</th><th>الصنف</th><th class="number">الكمية</th><th class="number">سعر الوحدة</th><th class="number">الخصم</th><th class="number">الصافي</th></tr></thead><tbody>${lineRows}</tbody></table>` : lineRows;
  const paidStatus = invoice.status === 'posted' && !isTemporaryInvoice(invoice) && amount(invoice.remainingAmount)
    ? invoice.remainingAmount === 0 ? 'مدفوعة بالكامل' : amount(invoice.paidAmount) && invoice.paidAmount > 0 ? 'مدفوعة جزئياً' : 'غير مدفوعة' : '';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>${escapeInvoiceHtml(docTitle)} ${escapeInvoiceHtml(docNumber)}</title><style>${styles(paper, profile)}</style></head><body>
    ${preview ? `<div class="toolbar" role="region" aria-label="خيارات الطباعة"><button type="button" id="vit-print-button">طباعة / حفظ PDF</button><p>${paper === 'a4' ? 'اختر A4 في إعدادات الطباعة؛ لحفظ PDF اختر حفظ كملف PDF.' : `اختر ورق رول ${profile.widthMm} مم من تعريف الطابعة، وألغِ الرؤوس والتذييلات. قد تحتاج إلى ضبط القياس والهوامش بحسب الطابعة.`}</p></div>` : ''}
    <main class="sheet" data-paper="${paper}" data-document="${credit ? 'credit' : 'sale'}"><header class="header"><div class="brand">${seller.logo ? `<img class="logo" alt="شعار البائع" referrerpolicy="no-referrer" src="${escapeInvoiceHtml(seller.logo)}">` : ''}<div><h2 class="brand-name">${textValue(seller.name)}</h2>${seller.address ? `<div class="seller-info">${textValue(seller.address)}</div>` : ''}${seller.phone ? `<div class="seller-info">هاتف البائع: ${code(seller.phone)}</div>` : ''}</div></div><div class="document-id"><h1>${escapeInvoiceHtml(docTitle)}</h1><strong>${code(docNumber)}</strong><span class="status">${escapeInvoiceHtml(credit ? 'إرجاع مرتبط' : stateLabel(invoice))}</span></div></header>
    ${!seller.historical ? `<p class="identity-note">${seller.hasSeller ? 'اسم البائع وشعاره من بيانات الشركة الحالية؛ لم تُحفظ هوية البائع تاريخياً في هذا السجل.' : 'هوية البائع التاريخية غير متاحة.'}</p>` : ''}
    ${notice ? `<p class="notice">${escapeInvoiceHtml(notice)}</p>` : ''}
    <div class="meta">${entry('العميل', textValue(customerDocumentName(invoice)))}${entry(credit ? 'تاريخ الإرجاع' : 'تاريخ الفاتورة', dateValue(date))}${originalRef}${entry('العملة', 'دينار عراقي (IQD)')}${!credit ? entry('طريقة الدفع عند الإصدار', textValue(methodLabel(invoice.paymentMethod))) : ''}${paidStatus ? entry('حالة الدفع', textValue(paidStatus)) : ''}${!credit && invoice.status === 'posted' && !isTemporaryInvoice(invoice) && invoice.remainingAmount > 0 ? entry('تاريخ الاستحقاق', dateValue(invoice.dueDate)) : ''}</div>
    ${credit ? '<h2 style="font-size:12pt">الأصناف من الفاتورة الأصلية المرتجعة</h2>' : ''}${rows}
    ${invoiceAmounts(invoice).warning ? '<p class="notice">بيانات الأصناف أو الإجماليات المسجلة غير متطابقة بالكامل. راجع السجل قبل اعتماد المستند؛ لم تُعدّل الأرقام المطبوعة.</p>' : ''}
    <section class="totals" aria-label="الإجماليات"><div class="currency">جميع المبالغ بالدينار العراقي (د.ع)</div>${discountSummary(invoice) + (credit ? creditSummary(credit) : settlement(invoice))}</section>
    ${!credit && linkedCreditNote(invoice) ? `<p class="credit-link">إشعار الإرجاع المرتبط: ${code(linkedCreditNote(invoice)!.creditNumber)}</p>` : ''}
    ${!credit && str(invoice.note) ? `<p class="note"><strong>ملاحظة:</strong> ${textValue(str(invoice.note))}</p>` : ''}
    <footer class="footer"><strong>${credit ? 'إشعار إرجاع محفوظ' : 'شكراً لتعاملكم معنا'}</strong><span dir="ltr">VIT ERP</span></footer></main></body></html>`;
}

// The text-sharing version follows exactly the same identity/status decisions
// as the print template. Never transmit private company or cost information.
export function invoiceShareText(invoice: InvoiceDocumentRecord, currentSeller?: InvoiceSellerIdentity): string {
  if (isTemporaryInvoice(invoice)) throw new Error('Temporary invoices cannot be shared as final invoices');
  const seller = sellerFor(invoice, currentSeller);
  const analysis = invoiceAmounts(invoice);
  const nonPayable = invoice.status === 'returned' || invoice.status === 'cancelled';
  return [
    `فاتورة بيع — ${seller.name}`, `رقم الفاتورة: ${invoice.invoiceNumber}`, `الحالة: ${stateLabel(invoice)}`,
    stateNotice(invoice), `العميل: ${customerDocumentName(invoice)}`, `التاريخ: ${dateText(invoice.invoiceDate ?? invoice.createdAt)}`,
    ...invoice.items.map((item, index) => `${index + 1}. ${item.productName} | ${money(item.quantity)} ${item.unit} × ${money(item.unitPrice)}${item.discount > 0 ? ` − ${money(item.discount)}` : ''} = ${money(item.total)} د.ع`),
    `المجموع قبل الخصم: ${money(invoice.subtotal)} د.ع`, ...(analysis.splitValid ? [`خصم الأصناف: ${money(analysis.lineDiscount)} د.ع`, `خصم الفاتورة: ${money(analysis.invoiceDiscount)} د.ع`] : [`إجمالي الخصم المسجل: ${money(invoice.discount)} د.ع`]),
    `الإجمالي: ${money(invoice.total)} د.ع`, `المدفوع المسجل: ${money(invoice.paidAmount)} د.ع`,
    `${nonPayable ? 'الرصيد المسجل (غير مستحق بهذا المستند)' : 'المتبقي للتحصيل'}: ${money(invoice.remainingAmount)} د.ع`,
    `طريقة الدفع عند الإصدار: ${methodLabel(invoice.paymentMethod)}`, ...(!nonPayable && invoice.remainingAmount > 0 ? [`الاستحقاق: ${dateText(invoice.dueDate)}`] : []),
    ...(linkedCreditNote(invoice) ? [`إشعار الإرجاع: ${linkedCreditNote(invoice)!.creditNumber}`] : []),
    ...(str(invoice.note) ? [`ملاحظة: ${str(invoice.note)}`] : []), 'شكراً لتعاملكم معنا',
  ].filter(Boolean).join('\n');
}

export function invoiceWhatsAppNumber(value?: string) {
  const normalized = str(value).replace(/[٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) >= 0x6f0 ? digit.charCodeAt(0) - 0x6f0 : digit.charCodeAt(0) - 0x660));
  const compact = normalized.replace(/[\s()-]/g, '');
  // Only an explicit international prefix or a recognizable Iraqi mobile.
  // An ambiguous local number must go through the user's share-target picker.
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact.slice(1);
  if (/^00[1-9]\d{7,14}$/.test(compact)) return compact.slice(2);
  if (/^07\d{9}$/.test(compact)) return `964${compact.slice(1)}`;
  if (/^9647\d{9}$/.test(compact)) return compact;
  return '';
}
