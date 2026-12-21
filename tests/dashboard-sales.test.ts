import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateDailySales, type SaleForSummary } from '../src/dashboard/salesSummary';

const now = new Date('2026-11-22T21:15:00Z');

function sale(overrides: Partial<SaleForSummary> = {}): SaleForSummary {
  return {
    id: 'sale-1',
    companyId: 'company-a',
    status: 'posted',
    soldAt: new Date('2026-11-22T21:00:00Z'),
    total: 10000,
    cashAmount: 4000,
    creditAmount: 6000,
    ...overrides,
  };
}

test('empty sales do not invent a comparison', () => {
  assert.deepEqual(calculateDailySales('company-a', [], now), {
    total: 0,
    count: 0,
    cashAmount: 0,
    creditAmount: 0,
    previousTotal: 0,
    percentageChange: null,
  });
});

test('uses Baghdad midnight, separates payment types, and skips cancelled and draft sales', () => {
  const result = calculateDailySales(
    'company-a',
    [
      sale(),
      sale({ id: 'yesterday', soldAt: new Date('2026-11-22T20:59:59Z'), total: 20000, cashAmount: 20000, creditAmount: 0 }),
      sale({ id: 'cancelled', status: 'cancelled' }),
      sale({ id: 'draft', status: 'draft' }),
    ],
    now,
  );
  assert.deepEqual(result, {
    total: 10000,
    count: 1,
    cashAmount: 4000,
    creditAmount: 6000,
    previousTotal: 20000,
    percentageChange: -50,
  });
});

test('deduplicates identical documents and rejects conflicting duplicates', () => {
  assert.equal(calculateDailySales('company-a', [sale(), sale()], now).count, 1);
  assert.throws(
    () => calculateDailySales('company-a', [sale(), sale({ cashAmount: 5000, creditAmount: 5000 })], now),
    /Conflicting duplicate/,
  );
});

test('rejects invalid dates, inconsistent amounts and non-integer IQD values', () => {
  assert.throws(() => calculateDailySales('company-a', [sale({ soldAt: new Date('invalid') })], now), /Invalid sales date/);
  assert.throws(() => calculateDailySales('company-a', [sale({ cashAmount: 1 })], now), /Invalid sale amounts/);
  assert.throws(() => calculateDailySales('company-a', [sale({ total: 1.5 })], now), /Invalid sale amounts/);
});

test('reports a decrease to zero and handles year boundaries', () => {
  const result = calculateDailySales(
    'company-a',
    [sale({ soldAt: new Date('2026-12-31T12:00:00Z') })],
    new Date('2026-12-31T21:30:00Z'),
  );
  assert.equal(result.total, 0);
  assert.equal(result.previousTotal, 10000);
  assert.equal(result.percentageChange, -100);
});

test('reports an increase compared with yesterday', () => {
  const result = calculateDailySales(
    'company-a',
    [
      sale(),
      sale({ id: 'yesterday', soldAt: new Date('2026-11-22T20:59:59Z'), total: 5000, cashAmount: 5000, creditAmount: 0 }),
    ],
    now,
  );
  assert.equal(result.percentageChange, 100);
});

test('rejects records from another company', () => {
  assert.throws(
    () => calculateDailySales('company-a', [sale({ companyId: 'company-b' })], now),
    /another company/,
  );
});
