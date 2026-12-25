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
  status: string; total: number; tipAmount?: number;
  invoiceDate?: Date; createdAt?: Date;
  items: readonly { quantity: number; unitCost?: number }[];
  costComplete?: boolean;
};

const isAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function snapshotUnitCost(value: unknown): number | undefined {
  return isAmount(value) ? value : undefined;
}

export function calculatePeriodProfit(
  sales: readonly ReportSale[], expenses: number | null, now: Date, period: 'month' | 'year',
) {
  let income = 0, tips = 0, knownCosts = 0, missingCostInvoices = 0;
  for (const sale of sales) {
    if (sale.status !== 'posted' || !isAccountingPeriod(accountingDate(sale), now, period)) continue;
    income += sale.total;
    tips += sale.tipAmount ?? 0;
    let complete = sale.costComplete !== false && sale.items.length > 0;
    for (const item of sale.items) {
      if (!isAmount(item.unitCost) || !isAmount(item.quantity) || item.quantity === 0
        || !Number.isSafeInteger(item.unitCost * item.quantity)) {
        complete = false;
      } else {
        knownCosts += item.unitCost * item.quantity;
      }
    }
    if (!complete) missingCostInvoices += 1;
  }
  // Tips are separately tracked for staff; never counted as business revenue.
  const costs = missingCostInvoices === 0 ? knownCosts : null;
  const gross = costs === null ? null : income - costs;
  return {
    income, tips, costs, missingCostInvoices, gross, expenses,
    net: gross === null || expenses === null ? null : gross - expenses,
  };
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
