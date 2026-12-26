const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const compiledIndex = fs.readFileSync(path.join(__dirname, '../lib/index.js'), 'utf8');
const policy = require('../lib/recoveryPolicy.js');

// Execute the compiled callable handler with an in-memory server-only
// Firestore, Auth and provider. Transactions commit atomically; nothing
// reaches Firebase or WhatsApp in these tests.
function fakeBackend({ known = true, deliveryOk = true, configured = true, duplicate = false } = {}) {
  const phone = '9647701234567';
  const uid = 'owner-1';
  const docs = new Map(known ? [
    ['recoveryContacts/' + uid, { phone, companyId: 'company1', role: 'owner' }],
    ['companies/company1/members/' + uid, { role: 'owner', status: 'active' }],
  ] : []);
  if (duplicate) {
    docs.set('recoveryContacts/owner-2', { phone, companyId: 'company2', role: 'owner' });
    docs.set('companies/company2/members/owner-2', { role: 'owner', status: 'active' });
  }
  let now = 1_800_000_000_000;
  const deliveries = [];
  const resetLinks = [];
  let authUserCreates = 0;
  let queue = Promise.resolve();
  const clone = (value) => value === undefined ? undefined : structuredClone(value);
  const doc = (key) => ({
    path: key,
    id: key.split('/').at(-1),
    get: async () => snapshot(key),
    collection: (segment) => collection(key + '/' + segment),
  });
  const snapshot = (key) => ({
    exists: docs.has(key),
    data: () => clone(docs.get(key)),
    id: key.split('/').at(-1),
    ref: doc(key),
  });
  const query = (matches, filters = [], max = Infinity) => ({
    where(field, comparison, value) {
      assert.equal(comparison, '==');
      return query(matches, [...filters, [field, value]], max);
    },
    limit(value) { return query(matches, filters, value); },
    async get() {
      const result = Array.from(docs.entries())
        .filter(([key, data]) => matches(key) && filters.every(([k, v]) => data[k] === v))
        .slice(0, max).map(([key]) => snapshot(key));
      return { docs: result, empty: result.length === 0, size: result.length };
    },
  });
  const collection = (name) => ({
    ...query((key) => key.startsWith(name + '/') && key.split('/').length === name.split('/').length + 1),
    doc: (id) => doc(name + '/' + id),
  });
  const db = {
    doc,
    collection,
    collectionGroup: (name) => query((key) => key.split('/').at(-2) === name),
    runTransaction(callback) {
      const result = queue.then(async () => {
        const operations = [];
        const tx = {
          get: async (ref) => snapshot(ref.path),
          set: (ref, data, options) => operations.push([ref.path, clone(data), !!options?.merge]),
          update: (ref, data) => operations.push([ref.path, clone(data), true]),
        };
        const value = await callback(tx);
        for (const [key, data, merge] of operations) {
          docs.set(key, merge ? { ...docs.get(key), ...data } : data);
        }
        return value;
      });
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  const auth = {
    async getUser(id) { return { email: id + '@test.invalid', disabled: false }; },
    async createUser() { authUserCreates++; throw new Error('test should not reach user creation'); },
    async generatePasswordResetLink(email) {
      const link = 'https://test.invalid/reset/' + encodeURIComponent(email);
      resetLinks.push(link);
      return link;
    },
  };
  class TestDate extends Date { static now() { return now; } }
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const modules = {
    'firebase-admin/app': { getApps: () => [{}], initializeApp: () => undefined },
    'firebase-admin/auth': { getAuth: () => auth },
    'firebase-admin/firestore': {
      FieldValue: { serverTimestamp: () => now },
      Timestamp: { fromMillis: (value) => value },
      getFirestore: () => db,
    },
    'firebase-functions/v2/https': { HttpsError, onCall: (handler) => handler },
    'firebase-functions/v2/firestore': { onDocumentCreated: (_path, handler) => handler },
    './recoveryPolicy': policy,
    './stockOperations': { makeStockSnapshotCallable: () => () => { throw new Error('stock snapshot callable is not part of recovery tests'); } },
    './financeCommands': { makeFinanceCallable: () => () => { throw new Error('finance callable is not part of recovery tests'); } },
  };
  const exports = {};
  vm.runInNewContext(compiledIndex, {
    exports,
    require: (name) => modules[name] || require(name),
    process: { env: configured ? { WHATSAPP_PROVIDER_URL: 'https://provider.test.invalid', WHATSAPP_PROVIDER_TOKEN: 'unit-test-key' } : {} },
    Date: TestDate, URL, AbortSignal,
    console: { warn() {} },
    fetch: async (_url, options) => {
      deliveries.push(JSON.parse(options.body));
      return { ok: deliveryOk };
    },
  });

  return {
    docs, deliveries, resetLinks, phone, uid,
    request: (number = phone) => exports.requestWhatsAppPasswordRecovery({ data: { phone: number } }),
    verify: (code, number = phone) => exports.verifyWhatsAppPasswordRecovery({ data: { phone: number, code } }),
    directMember: () => exports.createDirectMember({ auth: { uid }, data: { companyId: 'company1' } }),
    advance: (ms) => { now += ms; },
    authUserCreates: () => authUserCreates,
  };
}

test('configured requests do not reveal unknown phone, ambiguous mapping, rate or provider failures', async () => {
  const unknown = fakeBackend({ known: false });
  const ambiguous = fakeBackend({ duplicate: true });
  const failed = fakeBackend({ deliveryOk: false });
  assert.equal((await unknown.request()).status, 'sent');
  assert.equal((await ambiguous.request()).status, 'sent');
  assert.equal((await failed.request()).status, 'sent');
  assert.equal((await failed.request()).status, 'sent');
  assert.equal(unknown.deliveries.length, 0);
  assert.equal(ambiguous.deliveries.length, 0);
  assert.equal(failed.deliveries.length, 1);
  assert.equal((await failed.verify(failed.deliveries[0].code)).status, 'invalid');
  assert.equal((await fakeBackend({ configured: false }).request()).status, 'not_configured');
});

test('same phone cannot get duplicate concurrent sends and only one caller consumes the OTP', async () => {
  const b = fakeBackend();
  const requests = await Promise.all([b.request(), b.request(), b.request()]);
  assert.ok(requests.every((r) => r.status === 'sent'));
  assert.equal(b.deliveries.length, 1);
  const code = b.deliveries[0].code;
  const outcomes = await Promise.all([b.verify(code), b.verify(code)]);
  assert.equal(outcomes.filter((r) => r.status === 'verified').length, 1);
  assert.equal(outcomes.filter((r) => r.status === 'invalid').length, 1);
  assert.equal(b.resetLinks.length, 1);
});

test('wrong guesses accumulate across reissued OTPs and block even a correct code', async () => {
  const b = fakeBackend();
  await b.request();
  const incorrect = (code) => code === '100000' ? '100001' : '100000';
  for (let i = 0; i < 3; i++) {
    assert.equal((await b.verify(incorrect(b.deliveries[0].code))).status, 'invalid');
  }
  b.advance(policy.recoveryPolicy.cooldownMs);
  await b.request();
  assert.equal(b.deliveries.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.equal((await b.verify(incorrect(b.deliveries[1].code))).status, 'invalid');
  }
  assert.equal((await b.verify(b.deliveries[1].code)).status, 'invalid');
  b.advance(policy.recoveryPolicy.cooldownMs);
  await b.request();
  assert.equal(b.deliveries.length, 2);
  assert.equal(b.resetLinks.length, 0);
});

test('a contact change invalidates a previously issued challenge', async () => {
  const b = fakeBackend();
  await b.request();
  assert.equal(b.deliveries.length, 1);
  b.docs.set('recoveryContacts/' + b.uid, { phone: '9647701234568', companyId: 'company1', role: 'owner' });
  assert.equal((await b.verify(b.deliveries[0].code)).status, 'invalid');
  assert.equal(b.resetLinks.length, 0);
});

test('account-wide send cooldown and attempts cannot be evaded by changing phone', async () => {
  const b = fakeBackend();
  await b.request();
  const incorrect = (code) => code === '100000' ? '100001' : '100000';
  for (let i = 0; i < 3; i++) {
    await b.verify(incorrect(b.deliveries[0].code));
  }
  b.docs.set('recoveryContacts/' + b.uid, { phone: '9647701234568', companyId: 'company1', role: 'owner' });
  await b.request('9647701234568');
  assert.equal(b.deliveries.length, 1);
  b.advance(policy.recoveryPolicy.cooldownMs);
  await b.request('9647701234568');
  assert.equal(b.deliveries.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.equal((await b.verify(incorrect(b.deliveries[1].code), '9647701234568')).status, 'invalid');
  }
  assert.equal((await b.verify(b.deliveries[1].code, '9647701234568')).status, 'invalid');
  assert.equal(b.resetLinks.length, 0);
});

test('inactive admin is denied before creating an Auth user', async () => {
  const b = fakeBackend();
  b.docs.set('companies/company1/members/' + b.uid, { role: 'admin', status: 'disabled' });
  await assert.rejects(b.directMember(), { code: 'permission-denied' });
  assert.equal(b.authUserCreates(), 0);
});
