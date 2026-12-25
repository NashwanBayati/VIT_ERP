import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accountingDate, addBaghdadDays, baghdadDateKey, calculatePeriodProfit,
  collectPages, debtTiming, isAccountingPeriod, parseBaghdadDate, snapshotUnitCost,
} from '../src/finance/reporting.ts';

const now = new Date('2026-12-25T21:15:00Z'); // Dec 26 in Baghdad
const posted = (extra = {}) => ({
  status: 'posted', total: 10_000, tipAmount: 500,
  createdAt: new Date('2026-12-25T21:00:00Z'),
  items: [{ quantity: 2, unitCost: 3_000 }],
  ...extra,
});

test('accounting dates follow Baghdad midnight and reject impossible dates', () => {
  assert.equal(baghdadDateKey(now), '2026-12-26');
  assert.equal(baghdadDateKey(new Date('2026-12-25T20:59:59Z')), '2026-12-25');
  assert.equal(parseBaghdadDate('2026-12-26')?.toISOString(), '2026-12-26T09:00:00.000Z');
  assert.equal(parseBaghdadDate('2026-02-30'), null);
  assert.equal(baghdadDateKey(addBaghdadDays(parseBaghdadDate('2026-12-31'), 1)), '2027-01-01');
});

test('due today is not overdue; next three Iraq calendar days are due soon', () => {
  assert.equal(debtTiming(parseBaghdadDate('2026-12-25'), now), 'overdue');
  assert.equal(debtTiming(parseBaghdadDate('2026-12-26'), now), 'soon');
  assert.equal(debtTiming(parseBaghdadDate('2026-12-29'), now), 'soon');
  assert.equal(debtTiming(parseBaghdadDate('2026-12-30'), now), null);
});

test('backdated invoices use the selected accounting date; legacy uses creation date', () => {
  const sale = posted({ invoiceDate: parseBaghdadDate('2026-11-30') });
  assert.equal(baghdadDateKey(accountingDate(sale)), '2026-11-30');
  assert.equal(isAccountingPeriod(accountingDate(sale), now, 'month'), false);
  assert.equal(isAccountingPeriod(accountingDate(sale), now, 'year'), true);
  assert.equal(isAccountingPeriod(accountingDate(posted()), now, 'day'), true);
  assert.equal(isAccountingPeriod(parseBaghdadDate('2026-12-27'), now, 'month'), false);
});

test('gross and net profit use historical cost, exclude tips and returned or future invoices', () => {
  const result = calculatePeriodProfit([
    posted(), posted({ status: 'returned' }),
    posted({ invoiceDate: parseBaghdadDate('2026-12-27') }),
  ], 1_000, now, 'month');
  assert.deepEqual(result, {
    income: 10_000, tips: 500, costs: 6_000, missingCostInvoices: 0,
    gross: 4_000, expenses: 1_000, net: 3_000,
  });
  assert.equal(calculatePeriodProfit([], 2_000, now, 'month').net, -2_000);
  assert.equal(calculatePeriodProfit([posted()], null, now, 'month').net, null);
});

test('legacy missing or incomplete costs make profit unavailable, never estimated from current prices', () => {
  assert.equal(snapshotUnitCost(undefined), undefined);
  assert.equal(snapshotUnitCost(-1), undefined);
  assert.equal(snapshotUnitCost('0'), undefined);
  assert.equal(snapshotUnitCost(0), 0);
  const legacy = posted({ items: [{ quantity: 1 }] });
  const result = calculatePeriodProfit([posted(), legacy], 1000, now, 'month');
  assert.equal(result.income, 20_000);
  assert.equal(result.missingCostInvoices, 1);
  assert.equal(result.costs, null);
  assert.equal(result.gross, null);
  assert.equal(result.net, null);
  assert.equal(calculatePeriodProfit([posted({ costComplete: false })], 0, now, 'month').net, null);
  assert.equal(calculatePeriodProfit([posted({ items: [{ quantity: 1, unitCost: 0 }] })], 0, now, 'month').net, 10_000);
});

test('cursor pagination returns records beyond old limits and refuses a repeating cursor', async () => {
  const sales = Array.from({ length: 205 }, (_, i) => posted({ id: String(i) }));
  const all = await collectPages(async (after) => {
    const start = after === undefined ? 0 : Number(after) + 1;
    const records = sales.slice(start, start + 50);
    return { records, nextId: records.length === 50 ? records.at(-1).id : null };
  });
  assert.equal(all.length, 205);
  assert.equal(calculatePeriodProfit(all, 1000, now, 'month').income, 2_050_000);
  await assert.rejects(collectPages(async () => ({ records: [1], nextId: 'stuck' })), /pagination/);
});
