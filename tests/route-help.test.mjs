import test from 'node:test';
import assert from 'node:assert/strict';
import { getRouteHelp, routeHelpId, sectionMenuHelp } from '../src/components/routeHelpModel.ts';

const cases = [
  ['/', undefined, 'home'],
  ['/sales', undefined, 'saleInvoices'],
  ['/sales', 'new', 'saleNew'],
  ['/sales', 'invoices', 'saleInvoices'],
  ['/sales', 'hub', 'saleHub'],
  ['/sales', 'stock', 'stock'],
  ['/master-data/products', undefined, 'products'],
  ['/master-data/warehouses', undefined, 'warehouses'],
  ['/master-data/customers', undefined, 'customers'],
  ['/master-data/suppliers', undefined, 'suppliers'],
  ['/debts', undefined, 'debts'],
  ['/expenses', undefined, 'expenses'],
  ['/workers', undefined, 'workers'],
  ['/super-admin', undefined, 'superAdmin'],
  ['/support', undefined, 'support'],
  ['/profile', undefined, 'profile'],
];
test('all sections and sales views have concise, distinct Arabic instructions and examples', () => {
  const representedSections = new Set();
  for (const [pathname, view, expected] of cases) {
    const guide = getRouteHelp(pathname, view);
    assert.ok(guide, pathname);
    assert.equal(guide.id, expected);
    assert.match(guide.title, /[\u0600-\u06ff]/u);
    assert.match(guide.summary, /[\u0600-\u06ff]/u);
    assert.ok(guide.summary.length <= 110);
    assert.ok(guide.steps.length >= 3 && guide.steps.length <= 4);
    assert.ok(guide.steps.every(step => step.length > 10));
    assert.match(guide.example, /[\u0600-\u06ff]/u);
    representedSections.add(guide.section);
  }
  assert.deepEqual([...representedSections].sort(), Object.keys(sectionMenuHelp).sort());
  assert.ok(Object.values(sectionMenuHelp).every(text => text.length <= 65));
});

test('default sales view mirrors SalesScreen and unknown routes get no misleading guidance', () => {
  for (const view of [undefined, 'unknown', ['new', 'stock']]) {
    assert.equal(routeHelpId('/sales', view), 'saleInvoices');
  }
  assert.equal(routeHelpId('/master-data/customers/'), 'customers');
  for (const pathname of ['/invite', '/master-data/invalid', '/sale', '/something/profile']) {
    assert.equal(getRouteHelp(pathname), null);
  }
});

test('sensitive and restricted financial instructions match current capabilities', () => {
  const invoices = getRouteHelp('/sales', 'invoices');
  const stock = getRouteHelp('/sales', 'stock');
  const products = getRouteHelp('/master-data/products');
  const debts = getRouteHelp('/debts');
  assert.match(invoices.note, /لا يمكن تعديل أو حذف فاتورة مرحّلة مباشرة/u);
  assert.match(invoices.note, /لا يسجل ردّ المبلغ المدفوع/u);
  assert.match(stock.note, /لا تُدخل الرصيد الإجمالي مرة ثانية/u);
  assert.match(products.note, /لا يضيف الكمية تلقائياً/u);
  assert.match(debts.note, /آخر 50 فاتورة فقط/u);
  assert.match(getRouteHelp('/support').note, /لا تكتب كلمات المرور/u);
});
