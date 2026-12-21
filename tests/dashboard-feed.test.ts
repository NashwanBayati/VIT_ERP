import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  connectFirestoreEmulator, disableNetwork, enableNetwork, getFirestore, terminate,
} from 'firebase/firestore';
import {
  subscribeSalesFeed, subscribeValidatedSalesFeed, type SalesFeedState,
} from '../src/dashboard/salesFeed';
import { salesWindow } from '../src/dashboard/salesWindow';

test('Baghdad reporting window crosses midnight and year boundaries', () => {
  assert.deepEqual(salesWindow(new Date('2026-12-31T20:59:59Z')), {
    start: new Date('2026-12-29T21:00:00Z'),
    end: new Date('2026-12-31T21:00:00Z'),
  });
  assert.deepEqual(salesWindow(new Date('2026-12-31T21:00:00Z')), {
    start: new Date('2026-12-30T21:00:00Z'),
    end: new Date('2027-01-01T21:00:00Z'),
  });
  assert.throws(() => salesWindow(new Date('invalid')));
});

test('production sales feed remains disabled', () => {
  const states: SalesFeedState[] = [];
  const stop = subscribeSalesFeed('shop', (state) => states.push(state));
  assert.deepEqual(states, [{ status: 'unavailable' }]);
  stop();
});

test('validated feed checks readiness, reflects sales, and fails closed', async (t) => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), 'A local emulator is required');
  const projectId = 'demo-vit-erp';
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, 'dashboard-feed');
  const db = getFirestore(app);
  const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, Number(port), { mockUserToken: { sub: 'feed-admin' } });
  let stop = () => {};
  t.after(async () => {
    stop();
    await terminate(db);
    await deleteApp(app);
  });

  async function seed(path: string, fields: Record<string, object>) {
    const response = await fetch(`http://${host}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    assert.equal(response.ok, true, `Emulator seed failed: ${response.status}`);
  }

  const states: SalesFeedState[] = [];
  const listeners = new Set<(state: SalesFeedState) => void>();
  const record = (state: SalesFeedState) => {
    states.push(state);
    for (const listener of listeners) listener(state);
  };
  function next(predicate: (state: SalesFeedState) => boolean): Promise<SalesFeedState> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        listeners.delete(listener);
        reject(new Error('Timed out waiting for sales feed state'));
      }, 10000);
      const listener = (state: SalesFeedState) => {
        if (predicate(state)) {
          clearTimeout(timeout);
          listeners.delete(listener);
          resolve(state);
        }
      };
      listeners.add(listener);
    });
  }
  const isStatus = (status: SalesFeedState['status']) => (state: SalesFeedState) => state.status === status;

  await seed('companies/feed-shop', { status: { stringValue: 'active' } });
  await seed('companies/feed-shop/members/feed-admin', {
    status: { stringValue: 'active' }, role: { stringValue: 'admin' },
  });
  let waiting = next(isStatus('unavailable'));
  stop = subscribeValidatedSalesFeed(db, 'feed-shop', record);
  await waiting;

  waiting = next((state) => state.status === 'ready' && state.summary.count === 0);
  await seed('companies/feed-shop', {
    status: { stringValue: 'active' }, dashboardSalesV1Ready: { booleanValue: true },
  });
  await waiting;

  const sale = {
    companyId: { stringValue: 'feed-shop' },
    status: { stringValue: 'posted' },
    soldAt: { timestampValue: new Date().toISOString() },
    total: { integerValue: '10000' },
    cashAmount: { integerValue: '4000' },
    creditAmount: { integerValue: '6000' },
  };
  waiting = next((state) => state.status === 'ready' && state.summary.total === 10000);
  await seed('companies/feed-shop/sales/sale-1', sale);
  const ready = await waiting;
  assert.equal(ready.status, 'ready');
  if (ready.status === 'ready') {
    assert.equal(ready.summary.count, 1);
    assert.equal(ready.summary.cashAmount, 4000);
    assert.equal(ready.summary.creditAmount, 6000);
  }

  waiting = next(isStatus('error'));
  await seed('companies/feed-shop/sales/sale-1', { ...sale, companyId: { stringValue: 'other-shop' } });
  await waiting;

  await disableNetwork(db);
  stop();
  waiting = next(isStatus('offline'));
  stop = subscribeValidatedSalesFeed(db, 'feed-shop', record);
  await waiting;
  await enableNetwork(db);

  waiting = next(isStatus('denied'));
  stop();
  stop = subscribeValidatedSalesFeed(db, 'other-shop', record);
  await waiting;
  stop();
  const count = states.length;
  await seed('companies/feed-shop', { status: { stringValue: 'active' } });
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(states.length, count);
});
