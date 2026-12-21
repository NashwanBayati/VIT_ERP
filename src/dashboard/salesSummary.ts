export type SaleForSummary = {
  id: string;
  companyId: string;
  status: 'draft' | 'posted' | 'cancelled';
  soldAt: Date;
  total: number;
  cashAmount: number;
  creditAmount: number;
};

export type DailySalesSummary = {
  total: number;
  count: number;
  cashAmount: number;
  creditAmount: number;
  previousTotal: number;
  percentageChange: number | null;
};

const baghdadDate = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Baghdad',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

function dateKey(date: Date): string {
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid sales date');
  const parts = baghdadDate.formatToParts(date);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw new Error('Unable to determine local sales date');
  return `${year}-${month}-${day}`;
}

function previousDateKey(today: string): string {
  const [year, month, day] = today.split('-').map(Number);
  const previous = new Date(Date.UTC(year, month - 1, day - 1));
  return previous.toISOString().slice(0, 10);
}

function validAmount(amount: number): boolean {
  return Number.isSafeInteger(amount) && amount >= 0;
}

export function calculateDailySales(
  companyId: string,
  sales: readonly SaleForSummary[],
  now: Date,
): DailySalesSummary {
  if (!companyId) throw new Error('Missing company identifier');
  const today = dateKey(now);
  const yesterday = previousDateKey(today);
  const unique = new Map<string, string>();
  const result: DailySalesSummary = {
    total: 0,
    count: 0,
    cashAmount: 0,
    creditAmount: 0,
    previousTotal: 0,
    percentageChange: null,
  };

  for (const sale of sales) {
    if (sale.companyId !== companyId) throw new Error('Sale belongs to another company');
    if (!sale.id || !['posted', 'draft', 'cancelled'].includes(sale.status)) {
      throw new Error('Invalid sale identity or status');
    }
    const saleDate = dateKey(sale.soldAt);
    if (
      !validAmount(sale.total) ||
      !validAmount(sale.cashAmount) ||
      !validAmount(sale.creditAmount) ||
      sale.cashAmount + sale.creditAmount !== sale.total
    ) {
      throw new Error('Invalid sale amounts');
    }
    const fingerprint = JSON.stringify([
      sale.status,
      sale.soldAt.getTime(),
      sale.total,
      sale.cashAmount,
      sale.creditAmount,
    ]);
    const existing = unique.get(sale.id);
    if (existing !== undefined) {
      if (existing !== fingerprint) throw new Error('Conflicting duplicate sale');
      continue;
    }
    unique.set(sale.id, fingerprint);

    if (sale.status !== 'posted') continue;
    if (saleDate === today) {
      result.total += sale.total;
      result.cashAmount += sale.cashAmount;
      result.creditAmount += sale.creditAmount;
      result.count += 1;
    } else if (saleDate === yesterday) {
      result.previousTotal += sale.total;
    }
    if (
      !Number.isSafeInteger(result.total) ||
      !Number.isSafeInteger(result.cashAmount) ||
      !Number.isSafeInteger(result.creditAmount) ||
      !Number.isSafeInteger(result.previousTotal)
    ) {
      throw new Error('Sales total exceeds safe integer range');
    }
  }

  if (result.previousTotal > 0) {
    result.percentageChange =
      ((result.total - result.previousTotal) / result.previousTotal) * 100;
  }
  return result;
}
