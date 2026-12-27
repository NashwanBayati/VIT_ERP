import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDoc, getFirestore, serverTimestamp, setDoc, terminate, updateDoc } from 'firebase/firestore';
import { createProductRepository } from '../src/products/repository';
import { emptyProduct, validateProduct, validateOpeningStock } from '../src/products/productModel';

test('only name and unit are required, amounts are optional non-negative integers', () => {
  const form = { ...emptyProduct(), name: 'منتج', unit: 'قطعة' };
  assert.equal(validateProduct(form).purchasePrice, undefined);
  assert.equal(validateProduct({ ...form, salePrice: '١٠٠٠' }).salePrice, 1000);
  assert.throws(() => validateProduct({ ...form, unit: '' }));
  assert.throws(() => validateProduct({ ...form, purchasePrice: '-1' }));
  assert.throws(() => validateProduct({ ...form, minimumStock: '1.5' }));
});

test('opening stock is optional; valid positive Arabic digits only, active goods only', () => {
  const product = { ...emptyProduct(), name: 'Rice', unit: 'bag' };
  assert.equal(validateOpeningStock(product), undefined);
  assert.equal(validateOpeningStock(product, { warehouseId: '', quantity: '' }), undefined);
  assert.deepEqual(validateOpeningStock(product, { warehouseId: 'w1', quantity: '١٢' }), { warehouseId: 'w1', quantity: 12 });
  for (const draft of [{ warehouseId: 'w1', quantity: '' }, { warehouseId: 'w1', quantity: '0' }, { warehouseId: 'w1', quantity: '-1' }, { warehouseId: 'w1', quantity: '1.5' }, { warehouseId: '../other', quantity: '1' }]) {
    assert.throws(() => validateOpeningStock(product, draft));
  }
  assert.throws(() => validateOpeningStock({ ...product, itemType: 'service' }, { warehouseId: 'w1', quantity: '1' }));
  assert.throws(() => validateOpeningStock({ ...product, status: 'inactive' }, { warehouseId: 'w1', quantity: '1' }));
});

test('product creation allocates unique company numbers and protects relations', async (t) => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), 'A local emulator is required');
  const projectId = 'demo-vit-erp';
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, 'products');
  const db = getFirestore(app);
  const [hostname, port] = host.split(':');
  connectFirestoreEmulator(db, hostname, Number(port), { mockUserToken: { sub: 'product-admin' } });
  t.after(async () => { await terminate(db); await deleteApp(app); });

  async function seed(path: string, fields: Record<string, object>) {
    const response = await fetch(`http://${host}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
      method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    });
    assert.equal(response.ok, true);
  }
  await seed('companies/product-shop', { status: { stringValue: 'active' } });
  await seed('companies/product-shop/members/product-admin', {
    status: { stringValue: 'active' }, role: { stringValue: 'admin' },
    displayName: { stringValue: 'Editor' },
  });
  const repo = createProductRepository(db);
  await repo.addCategory('product-shop', 'Food');
  const categories = await repo.categories('product-shop');
  assert.equal(categories.length, 1);
  const input = {
    ...emptyProduct(), name: 'Rice', unit: 'bag', categoryId: categories[0].id,
    description: 'Description', notes: 'Note', salePrice: '500',
  };
  const ids = await Promise.all(Array.from({ length: 4 }, () => repo.create('product-shop', input, 'product-admin')));
  const records = (await repo.list('product-shop')).records;
  assert.deepEqual(records.map((record) => Number(record.sku)).sort((a, b) => a - b), [100, 101, 102, 103]);
  assert.equal(new Set(ids).size, 4);
  assert.equal(records[0].editorName, 'Editor');
  assert.equal(records[0].input.categoryId, categories[0].id);
  await repo.update('product-shop', ids[0], { ...input, salePrice: '' }, 'product-admin');
  const updated = (await getDoc(doc(db, 'companies', 'product-shop', 'products', ids[0]))).data();
  assert.equal(updated?.salePrice, undefined);
  assert.equal(updated?.updatedBy, 'product-admin');
  await assert.rejects(updateDoc(doc(db, 'companies', 'product-shop', 'products', ids[0]), {
    sku: '900', updatedBy: 'product-admin', updatedAt: serverTimestamp(),
  }), (error: { code?: string }) => error.code === 'permission-denied');
  await assert.rejects(repo.create('product-shop', { ...input, categoryId: 'missing' }, 'product-admin'));
  await assert.rejects(setDoc(doc(db, 'companies', 'product-shop', 'sequences', 'products'), {
    lastNumber: 900, productId: 'fake',
  }));
  await assert.rejects(setDoc(doc(db, 'companies', 'product-shop', 'products', 'standalone'), {
    ...validateProduct(input), sku: '104', createdBy: 'product-admin', updatedBy: 'product-admin',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  }), (error: { code?: string }) => error.code === 'permission-denied');
  await repo.setImage('product-shop', ids[0], undefined, 'ABCDEFGHIJKLMNOPQRST', 'product-admin');
  await assert.rejects(repo.setImage('product-shop', ids[0], undefined, 'ABCDEFGHIJKLMNOPQRSU', 'product-admin'));
  await repo.setImage('product-shop', ids[0], 'ABCDEFGHIJKLMNOPQRST', undefined, 'product-admin');
  await assert.rejects(updateDoc(doc(db, 'companies', 'product-shop', 'products', ids[0]), {
    imageId: '../other-shop/image', updatedBy: 'product-admin', updatedAt: serverTimestamp(),
  }), (error: { code?: string }) => error.code === 'permission-denied');
  await seed('companies/number-boundary', { status: { stringValue: 'active' } });
  await seed('companies/number-boundary/members/product-admin', {
    status: { stringValue: 'active' }, role: { stringValue: 'admin' },
  });
  await seed('companies/number-boundary/sequences/products', {
    lastNumber: { integerValue: '999' }, productId: { stringValue: 'previous' },
  });
  const boundaryId = await repo.create('number-boundary', { ...input, categoryId: '' }, 'product-admin');
  const boundary = (await getDoc(doc(db, 'companies', 'number-boundary', 'products', boundaryId))).data();
  assert.equal(boundary?.sku, '1000');
  await seed('companies/product-shop/warehouses/active-warehouse', { status: { stringValue: 'active' }, name: { stringValue: 'Main store' } });
  await seed('companies/product-shop/warehouses/inactive-warehouse', { status: { stringValue: 'inactive' } });
  const productId = repo.newProductId('product-shop');
  const opening = { warehouseId: 'active-warehouse', quantity: '١٢' };
  const creation = { productId, openingStock: opening };
  // Two simultaneous saves/transaction retries must produce one product and one balance.
  assert.deepEqual(await Promise.all([
    repo.create('product-shop', input, 'product-admin', creation),
    repo.create('product-shop', input, 'product-admin', creation)
  ]), [productId, productId]);
  const stockRef = doc(db, 'companies', 'product-shop', 'warehouseStock', `active-warehouse_${productId}`);
  const movementRef = doc(db, 'companies', 'product-shop', 'inventoryMovements', `opening_${productId}`);
  assert.equal((await getDoc(stockRef)).data()?.quantity, 12);
  assert.equal((await getDoc(movementRef)).data()?.quantity, 12);
  assert.equal((await getDoc(movementRef)).data()?.type, 'adjustment');
  await repo.update('product-shop', productId, { ...input, salePrice: '555' }, 'product-admin');
  assert.equal((await getDoc(stockRef)).data()?.quantity, 12);
  for (const warehouseId of ['missing-warehouse', 'inactive-warehouse']) {
    const rejectedId = repo.newProductId('product-shop');
    await assert.rejects(repo.create('product-shop', input, 'product-admin', {
      productId: rejectedId, openingStock: { warehouseId, quantity: '1' }
    }));
    assert.equal((await getDoc(doc(db, 'companies', 'product-shop', 'products', rejectedId))).exists(), false);
  }

});
