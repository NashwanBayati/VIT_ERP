// Expense period (يومية/أسبوعية/شهرية/سنوية/مخصص) and the share of an
// expense that belongs to the current month/year, so net profit is right:
// a yearly expense counts amount/12 in a month, a monthly expense counts
// in full in its month, and daily/weekly/custom expenses count the share
// of the days already elapsed in the period. Automatic occurrence copies
// (recurringFrom) count 0 here; their template's share is counted instead,
// so a recurring expense is never counted twice.

import { addBaghdadDays, baghdadDateKey } from '../finance/reporting';

export type ExpenseRecurrence = 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

export type ExpensePeriodInput = {
  amount: number;
  recurrence: ExpenseRecurrence;
  intervalDays?: number;
  createdAt?: Date;
  startDate?: Date;
  occurrenceDate?: Date;
  recurringFrom?: string;
};

function baghdadYmd(date: Date): { year: number; month: number; day: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Baghdad', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: value('year'), month: value('month'), day: value('day') };
}

const dayNumber = (ymd: { year: number; month: number; day: number }) =>
  Math.floor(Date.UTC(ymd.year, ymd.month - 1, ymd.day) / 86400000);

export function nextExpenseDue(
  start: Date, recurrence: ExpenseRecurrence, intervalDays: number, steps: number,
): Date {
  if (recurrence === 'monthly' || recurrence === 'yearly') {
    const months = recurrence === 'monthly' ? steps : steps * 12;
    const startYmd = baghdadYmd(start);
    const date = new Date(Date.UTC(startYmd.year, startYmd.month - 1 + months, 1, 9));
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(startYmd.day, lastDay));
    return date;
  }
  const days = recurrence === 'daily' ? 1
    : recurrence === 'weekly' ? 7
    : Math.max(1, intervalDays || 1);
  return addBaghdadDays(start, steps * days);
}

export function expensePeriodShare(
  expense: ExpensePeriodInput, period: 'month' | 'year', now: Date = new Date(),
): number {
  if (expense.recurringFrom) return 0;
  const nowYmd = baghdadYmd(now);
  if (expense.recurrence === 'once') {
    const date = expense.occurrenceDate ?? expense.createdAt;
    if (!date || baghdadDateKey(date) > baghdadDateKey(now)) return 0;
    const ymd = baghdadYmd(date);
    return ymd.year === nowYmd.year && (period === 'year' || ymd.month === nowYmd.month)
      ? expense.amount : 0;
  }
  const start = expense.startDate ?? expense.occurrenceDate ?? expense.createdAt;
  const startYmd = start ? baghdadYmd(start) : { year: nowYmd.year, month: 1, day: 1 };
  // Not started yet in this period.
  if (dayNumber(startYmd) > dayNumber(nowYmd)) {
    return 0;
  }
  // Whole calendar months the expense has been active in the period,
  // counting the current month. A monthly expense starting this month
  // counts in full for this month and once in the year summary.
  const activeMonths = period === 'month' ? 1
    : nowYmd.month - (startYmd.year === nowYmd.year ? startYmd.month : 1) + 1;
  if (expense.recurrence === 'monthly') return expense.amount * activeMonths;
  if (expense.recurrence === 'yearly') return Math.round((expense.amount / 12) * activeMonths);
  // Daily / weekly / custom: share of the days already elapsed in the
  // period since the expense started (today included).
  const periodStartDay = dayNumber({
    year: nowYmd.year, month: period === 'month' ? nowYmd.month : 1, day: 1,
  });
  const overlapDays = Math.max(0,
    dayNumber(nowYmd) - Math.max(dayNumber(startYmd), periodStartDay) + 1);
  const perDay = expense.recurrence === 'daily' ? expense.amount
    : expense.recurrence === 'weekly' ? expense.amount / 7
    : expense.amount / Math.max(1, expense.intervalDays || 1);
  return Math.round(perDay * overlapDays);
}
