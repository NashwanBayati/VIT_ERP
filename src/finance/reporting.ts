// Accounting dates are civil dates in Iraq, regardless of the device's timezone.
const iraqFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function baghdadDateKey(date: Date): string {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid accounting date');
  const parts = iraqFormat.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

// Store the civil date as noon in Baghdad (UTC+3) rather than local-device noon.
export function parseBaghdadDate(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 9));
  return Number.isFinite(date.getTime()) && baghdadDateKey(date) === text.trim() ? date : null;
}

export function addBaghdadDays(date: Date, days: number): Date {
  const noon = parseBaghdadDate(baghdadDateKey(date));
  if (!noon || !Number.isSafeInteger(days)) throw new Error('Invalid accounting date offset');
  return new Date(noon.getTime() + days * 86_400_000);
}

export function accountingDate(sale: { invoiceDate?: Date; createdAt?: Date }): Date | undefined {
  return sale.invoiceDate ?? sale.createdAt;
}

export function isAccountingPeriod(date: Date | undefined, now: Date, period: 'day' | 'month' | 'year'): boolean {
  if (!date) return false;
  const key = baghdadDateKey(date);
  const current = baghdadDateKey(now);
  const length = period === 'day' ? 10 : period === 'month' ? 7 : 4;
  return key.slice(0, length) === current.slice(0, length) && key <= current;
}

export function debtTiming(due: Date | undefined, now: Date): 'overdue' | 'soon' | null {
  if (!due) return null;
  const key = baghdadDateKey(due);
  return key < baghdadDateKey(now) ? 'overdue'
    : key <= baghdadDateKey(addBaghdadDays(now, 3)) ? 'soon' : null;
}

type ReportSale = {
  status: string; total: number;
  invoiceDate?: Date; createdAt?: Date;
  items: readonly { quantity: number; unitCost?: number }[];
  costComplete?: boolean;
  creditNote?: {total:number;createdAt?:Date};
};

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function snapshotUnitCost(value: unknown): number | undefined {
  return isAmount(value) ? value : undefined;
}

// A returned invoice with a separately issued credit note is recognized on
// its original accounting date and reversed on the credit-note date. A legacy
// return lacks trustworthy timing, so the historical period is flagged.
function periodEvents(sale:ReportSale, now:Date, period:'day'|'month'|'year') {
  const validOriginal=sale.status==='posted'||(sale.status==='returned'&&sale.creditNote?.createdAt&&sale.creditNote.total===sale.total);
  const post=Boolean(validOriginal&&isAccountingPeriod(accountingDate(sale),now,period));
  const reversal=Boolean(sale.status==='returned'&&sale.creditNote?.total===sale.total&&isAccountingPeriod(sale.creditNote?.createdAt,now,period));
  const unknownLegacy=sale.status==='returned'&&!validOriginal&&isAccountingPeriod(accountingDate(sale),now,period);
  return {post,reversal,unknownLegacy,factor:Number(post)-Number(reversal)};
}

export function calculatePeriodRevenue(sales:readonly ReportSale[],now:Date,period:'day'|'month'|'year') {
  let total=0, unverifiedReturns=0, issued=0;
  for(const sale of sales){
    const event=periodEvents(sale,now,period);
    total+=sale.total*event.factor;
    if(event.post)issued+=1;
    if(event.unknownLegacy)unverifiedReturns+=1;
    if(!Number.isSafeInteger(total))throw new Error('Accounting revenue overflow');
  }
  return {total,issued,unverifiedReturns};
}

export function calculatePeriodProfit(
  sales: readonly ReportSale[], expenses: number | null, now: Date, period: 'month' | 'year',
) {
  let income = 0, knownCosts = 0, missingCostInvoices = 0, unverifiedReturns=0;
  for (const sale of sales) {
    const event=periodEvents(sale,now,period);
    if(event.unknownLegacy)unverifiedReturns+=1;
    if(!event.factor)continue;
    income += sale.total*event.factor;
    let complete = sale.costComplete !== false && sale.items.length > 0;
    for (const item of sale.items) {
      if (!isAmount(item.unitCost) || !isAmount(item.quantity) || item.quantity === 0
        || !Number.isSafeInteger(item.unitCost * item.quantity)) {
        complete = false;
      } else {
        knownCosts += item.unitCost * item.quantity*event.factor;
      }
    }
    if (!complete) missingCostInvoices += 1;
    if(!Number.isSafeInteger(income)||!Number.isSafeInteger(knownCosts))throw new Error('Accounting profit overflow');
  }
  const costs = missingCostInvoices === 0 && unverifiedReturns===0 ? knownCosts : null;
  const gross = costs === null ? null : income - costs;
  return {
    income, costs, missingCostInvoices, unverifiedReturns, gross, expenses,
    net: gross === null || expenses === null ? null : gross - expenses,
  };
}

type ReceiptEvent = {amount:number;method:'cash'|'transfer'|'unknown';createdAt:Date};
export function calculatePeriodReceipts(
  input:{payments:readonly ReceiptEvent[];refunds:readonly ReceiptEvent[];activatedAt?:Date},
  now:Date,period:'day'|'month'|'year',
) {
  let received=0,refunded=0,cash=0,transfer=0,unknown=0;
  for(const event of input.payments){
    if(!isAmount(event.amount)||event.amount===0||!Number.isFinite(event.createdAt.getTime()))throw new Error('Invalid receipt event');
    if(!isAccountingPeriod(event.createdAt,now,period))continue;
    received+=event.amount;
    if(event.method==='cash')cash+=event.amount;
    else if(event.method==='transfer')transfer+=event.amount;
    else unknown+=event.amount;
  }
  for(const event of input.refunds){
    if(!isAmount(event.amount)||event.amount===0||!Number.isFinite(event.createdAt.getTime()))throw new Error('Invalid refund event');
    if(isAccountingPeriod(event.createdAt,now,period))refunded+=event.amount;
  }
  if([received,refunded,cash,transfer,unknown].some(x=>!Number.isSafeInteger(x)))throw new Error('Receipt total overflow');
  const current=baghdadDateKey(now);
  const beginning=period==='day'?current:period==='month'?current.slice(0,7)+'-01':current.slice(0,4)+'-01-01';
  // If activation occurred within this civil period its earlier receipts may
  // be missing, even if all displayed events are valid.
  const complete=!!input.activatedAt&&baghdadDateKey(input.activatedAt)<beginning&&unknown===0;
  return {received,refunded,net:received-refunded,cash,transfer,unknown,complete};
}

// A complete, cursor-based collection read. A repeating cursor is an error,
// not a reason to silently return a partial report.
export async function collectPages<T>(
  load: (after: string | undefined) => Promise<{ records: readonly T[]; nextId: string | null }>,
): Promise<T[]> {
  const records: T[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  while (true) {
    const page = await load(cursor);
    records.push(...page.records);
    if (!page.nextId) return records;
    if (seen.has(page.nextId) || page.records.length === 0) throw new Error('Invalid report pagination');
    seen.add(page.nextId);
    cursor = page.nextId;
  }
}
