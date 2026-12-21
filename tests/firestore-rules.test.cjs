const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase/app');
const {
  connectFirestoreEmulator, deleteDoc, doc, getDoc, getFirestore, serverTimestamp,
  setDoc, terminate, updateDoc,
} = require('firebase/firestore');

const projectId = 'demo-vit-erp';
const emulator = process.env.FIRESTORE_EMULATOR_HOST;

async function seed(path, fields) {
  const response = await fetch(
    `http://${emulator}/v1/projects/${projectId}/databases/(default)/documents/${path}`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields }),
    },
  );
  if (!response.ok) throw new Error(`Could not seed emulator: ${response.status}`);
}

function client(name, claims) {
  const app = initializeApp({ projectId, apiKey: 'emulator-only' }, name);
  const db = getFirestore(app);
  const [host, port] = emulator.split(':');
  connectFirestoreEmulator(db, host, Number(port), claims ? { mockUserToken: claims } : {});
  return { app, db };
}

async function denied(promise) {
  await assert.rejects(promise, (error) => error.code === 'permission-denied');
}

test('product and category rules isolate companies and enforce member roles', async (t) => {
  assert.ok(emulator && /^(127\.0\.0\.1|localhost):\d+$/.test(emulator));
  const clients = [];
  t.after(async () => {
    for (const { app, db } of clients) { await terminate(db); await deleteApp(app); }
  });
  await seed('companies/rule-products/products/existing', {
    name: { stringValue: 'Product' }, unit: { stringValue: 'piece' },
    sku: { stringValue: '100' }, status: { stringValue: 'active' },
  });
  for (const [id, role, status] of [['admin', 'admin', 'active'], ['sales', 'sales', 'active'], ['inactive', 'admin', 'inactive']]) {
    await seed(`companies/rule-products/members/${id}`, {
      status: { stringValue: status }, role: { stringValue: role },
    });
  }
  const getUser = (id, claims = { sub: id }) => {
    const user = client(`product-rules-${id}`, claims); clients.push(user); return user.db;
  };
  const admin = getUser('admin');
  const sales = getUser('sales');
  const inactive = getUser('inactive');
  const outsider = getUser('outsider');
  const superAdmin = getUser('superadmin', { sub: 'superadmin', vitSuperAdmin: true });
  const product = (db) => doc(db, 'companies', 'rule-products', 'products', 'existing');
  assert.equal((await getDoc(product(sales))).exists(), true);
  for (const db of [inactive, outsider, superAdmin]) await denied(getDoc(product(db)));
  await denied(getDoc(doc(admin, 'companies', 'other-company', 'products', 'existing')));
  const patch = { name: 'Updated', updatedBy: 'sales', updatedAt: serverTimestamp() };
  await denied(updateDoc(product(sales), patch));
  await denied(updateDoc(product(admin), { ...patch, updatedBy: 'sales' }));
  await denied(updateDoc(product(admin), { ...patch, updatedBy: 'admin', sku: '101' }));
  await updateDoc(product(admin), { ...patch, updatedBy: 'admin' });
  const category = { name: 'Category', status: 'active', createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await denied(setDoc(doc(sales, 'companies', 'rule-products', 'categories', 'one'), category));
  await setDoc(doc(admin, 'companies', 'rule-products', 'categories', 'one'), category);
  await denied(updateDoc(doc(admin, 'companies', 'rule-products', 'categories', 'one'), { name: 'Changed' }));
});

test('company sales rules isolate shops and restrict client writes', async (t) => {
  assert.ok(
    emulator && /^(127\.0\.0\.1|localhost):\d+$/.test(emulator),
    'These tests only run against a local Firestore emulator',
  );
  const clients = [];
  t.after(async () => {
    for (const { app, db } of clients) {
      await terminate(db);
      await deleteApp(app);
    }
  });

  await t.test('master data is readable by members and writable only by owners and admins', async (t) => {
    assert.ok(emulator && /^(127\.0\.0\.1|localhost):\d+$/.test(emulator));
    const users = [];
    t.after(async () => {
      for (const { app, db } of users) {
        await terminate(db);
        await deleteApp(app);
      }
    });
    await seed('companies/master-shop', { status: { stringValue: 'active' } });
    for (const role of ['owner', 'admin', 'sales', 'warehouse', 'accounting']) {
      await seed(`companies/master-shop/members/${role}`, {
        status: { stringValue: 'active' }, role: { stringValue: role },
      });
    }
    await seed('companies/master-shop/members/inactive', {
      status: { stringValue: 'inactive' }, role: { stringValue: 'admin' },
    });
    const getUser = (name, claims = { sub: name }) => {
      const user = client(`master-${name}`, claims);
      users.push(user);
      return user.db;
    };
    const owner = getUser('owner');
    const admin = getUser('admin');
    const otherRoles = ['sales', 'warehouse', 'accounting'].map((role) => getUser(role));
    const outsider = getUser('outsider');
    const inactive = getUser('inactive');
    const superAdmin = getUser('superadmin', { sub: 'superadmin', vitSuperAdmin: true });

    const cases = [
      ['customers', { name: 'Customer', status: 'active', phoneNumber: '', address: '' }],
      ['suppliers', { name: 'Supplier', status: 'active', phoneNumber: '', address: '' }],
      ['warehouses', { name: 'Warehouse', status: 'active', code: 'W1' }],
    ];
    for (const [kind, data] of cases) {
      const ref = (db, id) => doc(db, 'companies', 'master-shop', kind, id);
      const created = {
        ...data,
        ...(kind === 'customers' ? { createdBy: 'admin', updatedBy: 'admin' } : {}),
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      };
      await setDoc(ref(admin, 'entry'), created);
      await setDoc(ref(owner, 'owned'), {
        ...created, ...(kind === 'customers' ? { createdBy: 'owner', updatedBy: 'owner' } : {}),
      });
      for (const db of otherRoles) {
        assert.equal((await getDoc(ref(db, 'entry'))).exists(), true);
        await denied(setDoc(ref(db, 'forbidden'), created));
        await denied(updateDoc(ref(db, 'entry'), { name: 'Changed', updatedAt: serverTimestamp() }));
      }
      for (const db of [outsider, inactive, superAdmin]) {
        await denied(getDoc(ref(db, 'entry')));
        await denied(setDoc(ref(db, 'forbidden'), created));
      }
      await denied(getDoc(doc(admin, 'companies', 'shop-b', kind, 'entry')));
      await denied(setDoc(doc(admin, 'companies', 'shop-b', kind, 'entry'), created));
      await updateDoc(ref(admin, 'entry'), {
        name: 'Changed', updatedAt: serverTimestamp(),
        ...(kind === 'customers' ? { updatedBy: 'admin' } : {}),
      });
      await denied(updateDoc(ref(admin, 'entry'), { createdAt: serverTimestamp(), updatedAt: serverTimestamp() }));
      await denied(updateDoc(ref(admin, 'entry'), { secretField: true, updatedAt: serverTimestamp() }));
      await denied(deleteDoc(ref(admin, 'entry')));
      await denied(setDoc(ref(admin, 'bad-name'), { ...created, name: '   ' }));
    }
    const customer = doc(admin, 'companies', 'master-shop', 'customers', 'entry');
    await updateDoc(customer, {
      email: 'test@example.invalid', businessName: 'Business', notes: 'Note',
      customerCategory: 'Retail', creditLimit: 1000, updatedBy: 'admin', updatedAt: serverTimestamp(),
    });
    await denied(updateDoc(customer, { creditLimit: -1, updatedBy: 'admin', updatedAt: serverTimestamp() }));
    await denied(updateDoc(customer, { updatedBy: 'owner', updatedAt: serverTimestamp() }));
    await denied(updateDoc(customer, { createdBy: 'owner', updatedBy: 'admin', updatedAt: serverTimestamp() }));
    await denied(setDoc(doc(admin, 'companies', 'master-shop', 'customers', 'spoofed'), {
      name: 'Example', status: 'active', createdBy: 'owner', updatedBy: 'admin',
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    }));
  });

  await seed('companies/shop-a', {
    status: { stringValue: 'active' },
    ownerId: { stringValue: 'owner' },
  });
  await seed('companies/shop-b', { status: { stringValue: 'active' } });
  await seed('companies/shop-a/sales/sale-a', { total: { integerValue: '1000' } });
  await seed('companies/shop-b/sales/sale-b', { total: { integerValue: '2000' } });
  for (const role of ['owner', 'admin', 'sales', 'accounting', 'warehouse', 'other']) {
    await seed(`companies/shop-a/members/${role}`, {
      role: { stringValue: role },
      status: { stringValue: 'active' },
    });
  }
  await seed('companies/shop-a/members/inactive', {
    role: { stringValue: 'admin' },
    status: { stringValue: 'inactive' },
  });

  for (const role of ['owner', 'admin', 'sales', 'accounting', 'warehouse']) {
    const user = client(`test-${role}`, { sub: role });
    clients.push(user);
    assert.equal((await getDoc(doc(user.db, 'companies/shop-a/sales/sale-a'))).exists(), true);
    await denied(getDoc(doc(user.db, 'companies/shop-b/sales/sale-b')));
    await denied(setDoc(doc(user.db, 'companies/shop-a/sales/new-sale'), { total: 1 }));
  }

  for (const [name, claims] of [
    ['other', { sub: 'other' }],
    ['inactive', { sub: 'inactive' }],
    ['superadmin', { sub: 'superadmin', vitSuperAdmin: true }],
    ['anonymous', null],
  ]) {
    const user = client(`test-${name}`, claims);
    clients.push(user);
    await denied(getDoc(doc(user.db, 'companies/shop-a/sales/sale-a')));
  }

  const superAdmin = clients.find(({ app }) => app.name === 'test-superadmin');
  await setDoc(doc(superAdmin.db, 'companies/valid-new-shop'), {
    ownerId: 'owner',
    currency: 'IQD',
    country: 'IQ',
  });
  await denied(setDoc(doc(superAdmin.db, 'companies/untrusted-marker'), {
    ownerId: 'owner',
    currency: 'IQD',
    country: 'IQ',
    dashboardSalesV1Ready: true,
  }));
  const owner = clients.find(({ app }) => app.name === 'test-owner');
  await setDoc(doc(owner.db, 'companies/shop-a'), { name: 'Shop A' }, { merge: true });
  await denied(setDoc(doc(owner.db, 'companies/shop-a'), {
    status: 'active',
    dashboardSalesV1Ready: true,
  }, { merge: true }));
});
