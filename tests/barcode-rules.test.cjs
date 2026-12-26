const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectFirestoreEmulator, doc, getDoc, getFirestore, runTransaction, serverTimestamp, setDoc, terminate, updateDoc, writeBatch } = require('firebase/firestore');
const projectId = 'demo-vit-erp';
const host = process.env.FIRESTORE_EMULATOR_HOST;
async function seed(path, fields) {
  const response = await fetch('http://' + host + '/v1/projects/' + projectId + '/databases/(default)/documents/' + path,
    { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
  assert.equal(response.ok, true, await response.text());
}
const str = stringValue => ({ stringValue });
test('barcode registry rules reject duplicate, forged, cross-company and unready writes', async t => {
  assert.match(host, /^(127\.0\.0\.1|localhost):\d+$/);
  for (const shop of ['barcode-one', 'barcode-two', 'barcode-unready']) {
    await seed('companies/' + shop, { status: str('active') });
    await seed('companies/' + shop + '/members/barcode-admin', { status: str('active'), role: str('admin') });
    if (shop !== 'barcode-unready') await seed('companies/' + shop + '/barcodeSettings/indexV1', { ready: { booleanValue: true } });
  }
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, 'barcode-admin');
  const db = getFirestore(app); const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, +port, { mockUserToken: { sub: 'barcode-admin' } });
  t.after(async () => { await terminate(db); await deleteApp(app); });
  const create = (shop, id, barcode, key) => runTransaction(db, async tx => {
    const seq = doc(db, 'companies', shop, 'sequences', 'products');
    const claim = doc(db, 'companies', shop, 'barcodeIndex', key);
    const [current, existing] = await Promise.all([tx.get(seq), tx.get(claim)]);
    if (existing.exists()) throw new Error('conflict');
    const next = current.exists() ? current.data().lastNumber + 1 : 100;
    tx.set(seq, { lastNumber: next, productId: id });
    tx.set(doc(db, 'companies', shop, 'products', id), { name: 'Test', unit: 'piece', status: 'active', barcode, barcodeKey: key,
      sku: String(next), createdBy: 'barcode-admin', updatedBy: 'barcode-admin', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    tx.set(claim, { status: 'claimed', productId: id });
  });
  const key = 'gtin_00036000291452';
  const attempts = await Promise.allSettled([create('barcode-one', 'item-a', '036000291452', key), create('barcode-one', 'item-b', '0036000291452', key)]);
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(attempts.filter(x => x.status === 'rejected').length, 1);
  await assert.rejects(create('barcode-one', 'forged', '036000291452', 'raw_303336303030323931343532'));
  await create('barcode-two', 'item-c', '036000291452', key);
  await assert.rejects(create('barcode-unready', 'item-d', '036000291452', key));
  await assert.rejects(setDoc(doc(db, 'companies', 'barcode-unready', 'barcodeSettings', 'indexV1'), { ready: true }));
  await create('barcode-one', 'custom', 'ABC/ع', 'raw_4142432FD8B9');
  const winner = (await getDoc(doc(db, 'companies', 'barcode-one', 'barcodeIndex', key))).data().productId;
  await assert.rejects(updateDoc(doc(db, 'companies', 'barcode-one', 'products', winner), { barcode: 'x', barcodeKey: 'raw_78', updatedBy: 'barcode-admin', updatedAt: serverTimestamp() }));
  const batch = writeBatch(db);
  batch.update(doc(db, 'companies', 'barcode-one', 'products', winner), { barcode: '', barcodeKey: '', updatedBy: 'barcode-admin', updatedAt: serverTimestamp() });
  batch.delete(doc(db, 'companies', 'barcode-one', 'barcodeIndex', key));
  await batch.commit();
  assert.equal((await getDoc(doc(db, 'companies', 'barcode-one', 'barcodeIndex', key))).exists(), false);
});

test('actual product repository finds beyond the first page, rejects legacy duplicates and claims atomically', async t => {
  const ts = require('typescript');
  const fs = require('node:fs');
  const prior = require.extensions['.ts'];
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, filename);
  const { createProductRepository } = require('../src/products/repository.ts');
  const { emptyProduct } = require('../src/products/productModel.ts');
  if (prior) require.extensions['.ts'] = prior; else delete require.extensions['.ts'];
  const company = 'barcode-legacy';
  await seed('companies/' + company, { status: str('active') });
  await seed('companies/' + company + '/members/barcode-repo-admin', { status: str('active'), role: str('admin') });
  for (let i = 0; i < 53; i++) {
    await seed('companies/' + company + '/products/item' + String(i).padStart(3, '0'), {
      name: str('Test ' + i), unit: str('piece'), sku: str(String(i+100)), status: str('active'), barcode: str(i === 52 ? '036000291452' : '')
    });
  }
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, 'barcode-repo');
  const db = getFirestore(app); const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, +port, { mockUserToken: { sub: 'barcode-repo-admin' } });
  t.after(async () => { await terminate(db); await deleteApp(app); });
  const repo = createProductRepository(db);
  const found = await repo.findByBarcode(company, '0036000291452');
  assert.equal(found.kind, 'known'); assert.equal(found.record.id, 'item052');
  await seed('companies/' + company + '/products/item053', { name: str('Copy'), unit: str('piece'), sku: str('153'), status: str('inactive'), barcode: str('0036000291452') });
  assert.equal((await repo.findByBarcode(company, '036000291452')).kind, 'conflict');
  assert.deepEqual(await repo.findByBarcode(company, 'custom-unknown'), { kind: 'unknown', writable: false });
  await assert.rejects(repo.create(company, { ...emptyProduct(), name: 'New', unit: 'piece', barcode: 'custom-unknown' }, 'barcode-repo-admin'));
  const ready = 'barcode-ready-repository';
  await seed('companies/' + ready, { status: str('active') });
  await seed('companies/' + ready + '/members/barcode-repo-admin', { status: str('active'), role: str('admin') });
  await seed('companies/' + ready + '/barcodeSettings/indexV1', { ready: { booleanValue: true } });
  const product = { ...emptyProduct(), name: 'New', unit: 'piece', barcode: '036000291452' };
  const id = await repo.create(ready, product, 'barcode-repo-admin');
  const scan = await repo.findByBarcode(ready, '0036000291452');
  assert.equal(scan.kind, 'known'); assert.equal(scan.record.id, id);
  await assert.rejects(repo.create(ready, { ...product, barcode: '0036000291452' }, 'barcode-repo-admin'));
  await repo.update(ready, id, { ...product, barcode: 'custom/99' }, 'barcode-repo-admin');
  assert.equal((await repo.findByBarcode(ready, '036000291452')).kind, 'unknown');
  assert.equal((await repo.findByBarcode(ready, 'custom/99')).record.id, id);
  await repo.update(ready, id, { ...product, barcode: 'custom/99', status: 'inactive' }, 'barcode-repo-admin');
  assert.equal((await repo.findByBarcode(ready, 'custom/99')).kind, 'inactive');
});

test('new trial onboarding can initialize ready marker atomically and old clients cannot forge one', async t => {
  const ts = require('typescript');
  const fs = require('node:fs');
  const previous = require.extensions['.ts'];
  require.extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText, filename);
  const { ensureTrialCompany } = require('../src/data/trialCompany.ts');
  if (previous) require.extensions['.ts'] = previous; else delete require.extensions['.ts'];
  await seed('systemConfig/trialWindow', { startedAt: { timestampValue: '2026-10-01T00:00:00Z' } });
  const uid = 'barcode-trial-new';
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, uid);
  const db = getFirestore(app); const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, +port, { mockUserToken: { sub: uid } });
  t.after(async () => { await terminate(db); await deleteApp(app); });
  const company = await ensureTrialCompany(db, uid);
  assert.equal((await getDoc(doc(db, 'companies', company.companyId, 'barcodeSettings', 'indexV1'))).data().ready, true);
  await assert.rejects(updateDoc(doc(db, 'companies', company.companyId, 'barcodeSettings', 'indexV1'), { ready: false }));
});

test('legacy barcode writes remain compatible until explicit migration freeze, then claims are mandatory', async t => {
  const shop = 'barcode-staged-legacy';
  const uid = 'barcode-legacy-owner';
  await seed('companies/' + shop, { status: str('active') });
  await seed('companies/' + shop + '/members/' + uid, { status: str('active'), role: str('admin') });
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, uid);
  const db = getFirestore(app); const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, +port, { mockUserToken: { sub: uid } });
  t.after(async () => { await terminate(db); await deleteApp(app); });
  const item = doc(db, 'companies', shop, 'products', 'legacy');
  const batch = writeBatch(db);
  batch.set(doc(db, 'companies', shop, 'sequences', 'products'), { productId: 'legacy', lastNumber: 100 });
  batch.set(item, { name: 'Old client', unit: 'piece', status: 'active', barcode: 'legacy-first', sku: '100',
    createdBy: uid, updatedBy: uid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  await batch.commit();
  await updateDoc(item, { barcode: 'legacy-next', updatedBy: uid, updatedAt: serverTimestamp() });
  await seed('companies/' + shop + '/barcodeSettings/indexV1', { ready: { booleanValue: false }, migrating: { booleanValue: true } });
  await assert.rejects(updateDoc(item, { barcode: 'blocked', updatedBy: uid, updatedAt: serverTimestamp() }));
  await updateDoc(item, { name: 'Renamed', updatedBy: uid, updatedAt: serverTimestamp() });
  await seed('companies/' + shop + '/barcodeSettings/indexV1', { ready: { booleanValue: true }, migrating: { booleanValue: false } });
  await assert.rejects(updateDoc(item, { barcode: 'blocked-ready', updatedBy: uid, updatedAt: serverTimestamp() }));
});
