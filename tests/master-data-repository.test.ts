import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { collection, connectFirestoreEmulator, doc, getDoc, getFirestore, serverTimestamp, terminate, writeBatch } from 'firebase/firestore';
import { createMasterDataRepository, DEFAULT_WAREHOUSE_ID } from '../src/masterData/repository';

test('master-data repository pages, saves and keeps writes disabled by default', async (t) => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), 'A local emulator is required');
  const projectId = 'demo-vit-erp';
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, 'master-repository');
  const db = getFirestore(app);
  const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, Number(port), { mockUserToken: { sub: 'repo-admin' } });
  t.after(async () => { await terminate(db); await deleteApp(app); });

  async function seed(path: string, fields: Record<string, object>) {
    const response = await fetch(`http://${host}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    assert.equal(response.ok, true);
  }
  await seed('companies/repo-shop', { status: { stringValue: 'active' } });
  await seed('companies/repo-shop/members/repo-admin', {
    status: { stringValue: 'active' }, role: { stringValue: 'admin' },
    displayName: { stringValue: 'Test Admin' },
  });

  const repo = createMasterDataRepository(db, true);
  const disabled = createMasterDataRepository(db, false);
  assert.equal(await repo.canEdit('repo-shop', 'repo-admin'), true);
  await assert.rejects(disabled.save('repo-shop', 'customers', { status: 'active', name: 'Disabled' }));
  assert.deepEqual(await repo.list('repo-shop', 'customers'), { records: [], nextId: null });
  // A new shop receives exactly one default warehouse, even if first-run
  // setup retries from two sessions. Inactive/existing records are preserved.
  await assert.rejects(disabled.ensureDefaultWarehouse('repo-shop'));
  const defaults = await Promise.all([
    repo.ensureDefaultWarehouse('repo-shop'),
    repo.ensureDefaultWarehouse('repo-shop'),
  ]);
  assert.deepEqual(defaults, [DEFAULT_WAREHOUSE_ID, DEFAULT_WAREHOUSE_ID]);
  const defaultWarehouses = await repo.list('repo-shop', 'warehouses');
  assert.equal(defaultWarehouses.records.length, 1);
  assert.deepEqual(defaultWarehouses.records[0].values, {
    status: 'active', name: 'المخزن الرئيسي', code: 'MAIN',
  });
  assert.equal(await repo.ensureDefaultWarehouse('repo-shop'), DEFAULT_WAREHOUSE_ID);
  await repo.save('repo-shop', 'warehouses', { status: 'inactive', name: 'المخزن الرئيسي', code: 'MAIN' }, DEFAULT_WAREHOUSE_ID);
  assert.equal(await repo.ensureDefaultWarehouse('repo-shop'), null);
  const manual = await repo.save('repo-shop', 'warehouses', { status: 'active', name: 'مخزن آخر', code: 'B' });
  assert.equal(await repo.ensureDefaultWarehouse('repo-shop'), manual);
  const unchanged = await repo.list('repo-shop', 'warehouses');
  assert.equal(unchanged.records.length, 2);
  assert.equal(unchanged.records.find((row) => row.id === DEFAULT_WAREHOUSE_ID)?.values.status, 'inactive');

  await repo.save('repo-shop', 'customers', {
    status: 'active', name: 'First', phoneNumber: '1', address: 'A',
    email: 'test@example.invalid', businessName: 'Business', customerCategory: 'Retail',
    notes: 'Note', creditLimit: '1000',
  }, undefined, 'repo-admin');
  const first = await repo.list('repo-shop', 'customers');
  assert.equal(first.records.length, 1);
  assert.equal(first.records[0].values.name, 'First');
  assert.equal(first.records[0].values.creditLimit, '1000');
  assert.equal(first.records[0].editorName, 'Test Admin');
  await repo.save('repo-shop', 'customers', {
    status: 'inactive', name: 'Updated', phoneNumber: '', address: '', creditLimit: '',
  }, first.records[0].id, 'repo-admin');
  const updated = (await getDoc(doc(db, 'companies', 'repo-shop', 'customers', first.records[0].id))).data();
  assert.equal(updated?.status, 'inactive');
  assert.equal(updated?.creditLimit, undefined);
  assert.equal(updated?.createdBy, 'repo-admin');
  assert.equal(updated?.updatedBy, 'repo-admin');

  await seed('companies/repo-shop/customers/legacy', {
    name: { stringValue: 'Legacy' }, status: { stringValue: 'active' }, openingBalance: { integerValue: '250' },
  });
  await repo.save('repo-shop', 'customers', { status: 'active', name: 'Legacy updated', phoneNumber: '', address: '' }, 'legacy', 'repo-admin');
  assert.equal((await getDoc(doc(db, 'companies', 'repo-shop', 'customers', 'legacy'))).data()?.openingBalance, 250);

  const batch = writeBatch(db);
  const customers = collection(db, 'companies', 'repo-shop', 'customers');
  for (let i = 0; i < 50; i += 1) {
    batch.set(doc(customers, `extra-${String(i).padStart(2, '0')}`), {
      name: `Entry ${i}`, status: 'active', createdBy: 'repo-admin', updatedBy: 'repo-admin',
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();
  const pageOne = await repo.list('repo-shop', 'customers');
  assert.equal(pageOne.records.length, 50);
  assert.ok(pageOne.nextId);
  const pageTwo = await repo.list('repo-shop', 'customers', pageOne.nextId);
  assert.equal(pageTwo.records.length, 2);
  assert.equal(pageTwo.nextId, null);
  assert.equal(new Set([...pageOne.records, ...pageTwo.records].map((item) => item.id)).size, 52);
});
