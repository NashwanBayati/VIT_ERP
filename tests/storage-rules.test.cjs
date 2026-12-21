const assert = require('node:assert/strict');
const test = require('node:test');
const { initializeApp, deleteApp } = require('firebase/app');
const { connectStorageEmulator, deleteObject, getMetadata, getStorage, ref, uploadBytes } = require('firebase/storage');

const projectId = 'demo-vit-erp';
const firestore = process.env.FIRESTORE_EMULATOR_HOST;
const storage = process.env.FIREBASE_STORAGE_EMULATOR_HOST;

async function seed(path, fields) {
  const response = await fetch(`http://${firestore}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
    method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  if (!response.ok) throw new Error(`Could not seed emulator: ${response.status}`);
}

test('product images enforce company membership, role, type and size', async (t) => {
  assert.match(firestore || '', /^(127\.0\.0\.1|localhost):\d+$/);
  assert.match(storage || '', /^(127\.0\.0\.1|localhost):\d+$/);
  await seed('companies/image-shop/products/product', { name: { stringValue: 'Test' } });
  for (const [id, role, status] of [['admin', 'admin', 'active'], ['sales', 'sales', 'active'], ['inactive', 'admin', 'inactive']]) {
    await seed(`companies/image-shop/members/${id}`, { role: { stringValue: role }, status: { stringValue: status } });
  }
  const clients = [];
  t.after(async () => { for (const app of clients) await deleteApp(app); });
  function client(id) {
    const app = initializeApp({ projectId, apiKey: 'emulator-only', storageBucket: `${projectId}.appspot.com` }, `storage-${id}`);
    clients.push(app);
    const instance = getStorage(app);
    const [host, port] = storage.split(':');
    connectStorageEmulator(instance, host, Number(port), { mockUserToken: { sub: id } });
    return instance;
  }
  const admin = client('admin');
  const sales = client('sales');
  const inactive = client('inactive');
  const outsider = client('outsider');
  const image = 'companies/image-shop/productImages/product/ABCDEFGHIJKLMNOPQRST';
  const denied = async (promise) => assert.rejects(promise, (error) => error.code === 'storage/unauthorized');
  await uploadBytes(ref(admin, image), new Uint8Array([1, 2, 3]), { contentType: 'image/png' });
  await getMetadata(ref(sales, image));
  await denied(getMetadata(ref(inactive, image)));
  await denied(getMetadata(ref(outsider, image)));
  await denied(uploadBytes(ref(sales, 'companies/image-shop/productImages/product/ABCDEFGHIJKLMNOPQRSU'), new Uint8Array([1]), { contentType: 'image/png' }));
  await denied(uploadBytes(ref(admin, 'companies/other-shop/productImages/product/ABCDEFGHIJKLMNOPQRSU'), new Uint8Array([1]), { contentType: 'image/png' }));
  await denied(uploadBytes(ref(admin, 'companies/image-shop/productImages/missing/ABCDEFGHIJKLMNOPQRSU'), new Uint8Array([1]), { contentType: 'image/png' }));
  await denied(uploadBytes(ref(admin, 'companies/image-shop/productImages/product/ABCDEFGHIJKLMNOPQRSU'), new Uint8Array([1]), { contentType: 'text/plain' }));
  await denied(uploadBytes(ref(admin, 'companies/image-shop/productImages/product/ABCDEFGHIJKLMNOPQRSU'), new Uint8Array(5 * 1024 * 1024 + 1), { contentType: 'image/png' }));
  await denied(uploadBytes(ref(admin, image), new Uint8Array([2]), { contentType: 'image/png' }));
  await denied(deleteObject(ref(sales, image)));
  await deleteObject(ref(admin, image));
});
