import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveGuide, emptyGuidePreferences, guideStorageKey, isResolved,
  readGuidePreferences, setupDestination, toggleOptionalStep,
} from '../src/onboarding/setupModel.ts';

const sampleProfile = { name: 'محل اختبار', phone: '', email: '', address: '', logoUrl: '' };
const empty = {
  profile: sampleProfile, products: [], warehouses: [], stock: [],
  hasCustomer: false, hasSupplier: false, hasWorker: false,
};
const product = (id, itemType = 'product', status = 'active', salePrice = '2000') => ({
  id, input: { itemType, status, salePrice, name: 'منتج اختبار' },
});
const warehouse = (id, status = 'active', incomplete = false) => ({ id, values: { status }, incomplete });
const state = (evidence, id, skipped = []) => deriveGuide(evidence, skipped).find(s => s.id === id).state;

test('signup name already persisted is recognized first, optional contact is not forced', () => {
  const steps = deriveGuide(empty);
  assert.equal(steps[0].id, 'company');
  assert.equal(steps[0].state, 'done');
  assert.equal(steps[1].optional, true);
  assert.equal(state(empty, 'contact'), 'todo');
  assert.equal(state({ ...empty, profile: { ...sampleProfile, name: 'شركة تجريبية' } }, 'company'), 'todo');
});

test('server evidence unknown cannot become completed merely from existing session', () => {
  const missing = { ...empty, profile: null, products: null, warehouses: null, stock: null, hasSupplier: null, hasWorker: null };
  assert.equal(state(missing, 'company'), 'unknown');
  assert.equal(state(missing, 'catalog'), 'unknown');
  assert.equal(state(missing, 'warehouse'), 'unknown');
  assert.equal(state(missing, 'stock'), 'unknown');
  assert.equal(state(missing, 'worker'), 'unknown');
});

test('service-only company needs neither warehouse nor stock', () => {
  const evidence = { ...empty, products: [product('haircut', 'service')] };
  assert.equal(state(evidence, 'catalog'), 'done');
  assert.equal(state(evidence, 'warehouse'), 'not-needed');
  assert.equal(state(evidence, 'stock'), 'not-needed');
});

test('physical product requires a real active warehouse; unfinished catalogue not assumed', () => {
  assert.equal(state(empty, 'warehouse'), 'waiting');
  assert.equal(state(empty, 'stock'), 'waiting');
  assert.equal(state({ ...empty, products: [product('cable','product','active','')] }, 'catalog'), 'todo');
  const data = { ...empty, products: [product('cable')], warehouses: [warehouse('inactive', 'inactive'), warehouse('invalid', 'active', true)] };
  assert.equal(state(data, 'warehouse'), 'todo');
  assert.equal(state(data, 'stock'), 'waiting');
});

test('opening quantity requires real matching product AND active warehouse with positive quantity', () => {
  const data = { ...empty, products: [product('cable'), product('service','service'), product('inactive','product','inactive')],
    warehouses: [warehouse('active'), warehouse('disabled','inactive')],
  };
  assert.equal(state(data, 'stock'), 'todo');
  for (const row of [
    { productId: 'other', warehouseId: 'active', quantity: 10 },
    { productId: 'cable', warehouseId: 'disabled', quantity: 10 },
    { productId: 'service', warehouseId: 'active', quantity: 10 },
    { productId: 'inactive', warehouseId: 'active', quantity: 10 },
    { productId: 'cable', warehouseId: 'active', quantity: 0 },
    { productId: 'cable', warehouseId: 'active', quantity: -2 },
  ]) assert.equal(state({ ...data, stock: [row] }, 'stock'), 'todo');
  assert.equal(state({ ...data, stock: [{ productId: 'cable', warehouseId: 'active', quantity: 7 }] }, 'stock'), 'done');
});

test('skipping is limited to optional tasks and real saved data overrides a prior skip', () => {
  let pref = emptyGuidePreferences(true);
  const company = deriveGuide({ ...empty, profile: null })[0];
  assert.deepEqual(toggleOptionalStep(pref, company), pref);
  const contact = deriveGuide(empty).find(s => s.id === 'contact');
  pref = toggleOptionalStep(pref, contact);
  assert.deepEqual(pref.skipped, ['contact']);
  assert.equal(state(empty, 'contact', pref.skipped), 'skipped');
  assert.equal(state({ ...empty, profile: { ...sampleProfile, address: 'Baghdad' } }, 'contact', pref.skipped), 'done');
  const skipped = deriveGuide(empty, pref.skipped).find(s => s.id === 'contact');
  assert.deepEqual(toggleOptionalStep(pref, skipped).skipped, []);
});

test('guide storage is user and tenant scoped, corrupted preferences fail closed', () => {
  assert.notEqual(guideStorageKey('company-A','user-1'), guideStorageKey('company-A','user-2'));
  assert.notEqual(guideStorageKey('company-A','user-1'), guideStorageKey('company-B','user-1'));
  assert.deepEqual(readGuidePreferences('invalid', false), emptyGuidePreferences(false));
  const read = readGuidePreferences(JSON.stringify({ opened: false, skipped: ['company','stock','stock','???'], finished: true }), true);
  assert.deepEqual(read, { opened: false, skipped: ['stock'], finished: true });
});

test('only actual saved, optional skipped and not-needed tasks resolve; title count is not evidence', () => {
  assert.equal(isResolved('unknown'), false);
  assert.equal(isResolved('waiting'), false);
  assert.equal(isResolved('todo'), false);
  assert.equal(isResolved('done'), true);
  assert.equal(isResolved('skipped'), true);
  assert.equal(isResolved('not-needed'), true);
});

test('guided navigation retains existing normal form query and adds only return marker', () => {
  assert.equal(setupDestination('/master-data/products?action=new', 12), '/master-data/products?action=new&setup=1&t=12');
  assert.equal(setupDestination('/profile', 13), '/profile?setup=1&t=13');
});
