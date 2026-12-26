import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveSelection, selectRecord, upsertVisibleRecord, draftNavigationDecision, recordLayout, invoiceCommands, masterCommands,
  expenseCommands, recordPrintHtml,
} from '../src/components/recordWorkspaceModel.ts';

const records = [
  { id: 'one', name: 'متجر النور' },
  { id: 'two', name: 'متجر الرافدين' },
];

test('a list never silently selects its first record, and tracks selected ID rather than index', () => {
  const scope = 'tenant-a:customer';
  assert.equal(resolveSelection(records, selectRecord(scope, null), scope), undefined);
  const picked = selectRecord(scope, 'two');
  assert.equal(picked.tab, 'list');
  assert.equal(resolveSelection(records, picked, scope), records[1]);
  assert.equal(resolveSelection([...records].reverse(), picked, scope), records[1]);
  assert.equal(resolveSelection([records[0]], picked, scope), undefined);
  assert.equal(resolveSelection(records, selectRecord(scope, 'two', 'details'), scope), records[1]);
});

test('record identity cannot cross company, user or module scope', () => {
  const selected = selectRecord('tenant-a:user-a:products', 'one');
  for (const scope of ['tenant-b:user-a:products', 'tenant-a:user-b:products', 'tenant-a:user-a:customers']) {
    assert.equal(resolveSelection(records, selected, scope), undefined);
  }
  assert.equal(resolveSelection([], selected, selected.scope), undefined);
});

test('posted invoices never allow direct edit/delete and return respects role, status and busy state', () => {
  const posted = invoiceCommands('posted', true, false);
  assert.deepEqual(posted, { create: true, view: true, edit: false, remove: false, return: true, print: true });
  assert.equal(invoiceCommands('posted', false, false).return, false);
  assert.equal(invoiceCommands('posted', false, false).create, false);
  assert.equal(invoiceCommands('posted', true, true).return, false);
  for (const status of ['returned', 'cancelled', 'draft', undefined]) {
    assert.equal(invoiceCommands(status, true, false).return, false);
    assert.equal(invoiceCommands(status, true, false).remove, false);
    assert.equal(invoiceCommands(status, true, false).edit, false);
  }
  assert.equal(invoiceCommands(undefined, true, false).print, false);
});

test('master-data deactivation needs a complete active record and write permission', () => {
  assert.deepEqual(masterCommands('active', true, true, false, false),
    { create: true, edit: true, deactivate: true, view: true, print: true });
  assert.equal(masterCommands('inactive', true, true, false, false).deactivate, false);
  assert.equal(masterCommands('active', false, true, false, false).edit, false);
  assert.equal(masterCommands('active', true, true, true, false).deactivate, false);
  assert.equal(masterCommands('active', true, false, false, false).edit, false);
  assert.equal(masterCommands('active', true, true, false, true).deactivate, false);
  assert.equal(masterCommands(undefined, true, true, false, false).print, false);
});

test('generated recurring expenses are read-only and no expense is hard deleted', () => {
  assert.equal(expenseCommands(true, true, true, false).edit, false);
  assert.equal(expenseCommands(true, false, false, false).edit, false);
  assert.equal(expenseCommands(true, false, true, true).edit, false);
  assert.equal(expenseCommands(true, false, true, false).edit, true);
  assert.equal(expenseCommands(true, false, true, false).remove, false);
  assert.equal(expenseCommands(false, false, true, false).print, false);
});

test('mobile, tablet and desktop breakpoints preserve readable table and toolbar variants', () => {
  for (const width of [320, 375, 390, 430]) assert.deepEqual(recordLayout(width), { compact: true, wide: false });
  for (const width of [440, 768, 899]) assert.deepEqual(recordLayout(width), { compact: false, wide: false });
  for (const width of [900, 1024, 1440]) assert.deepEqual(recordLayout(width), { compact: false, wide: true });
});

test('selected-record print is RTL and escapes arbitrary record values; unrelated records never appear', () => {
  const selected = resolveSelection(records, selectRecord('tenant:user:customers', 'two'), 'tenant:user:customers');
  const html = recordPrintHtml('العميل <&>', [{ label: 'الاسم', value: selected.name },
    { label: 'ملاحظات', value: '<script>alert("bad")</script>' }]);
  assert.match(html, /dir="rtl"/);
  assert.match(html, /متجر الرافدين/);
  assert.doesNotMatch(html, /متجر النور/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;bad&quot;\)&lt;\/script&gt;/);
});

test('verified save remains visible outside the loaded page and updates only its own ID', () => {
  const saved = { id: 'outside-page', name: 'new' };
  const page = upsertVisibleRecord(records, saved);
  assert.equal(page.length, records.length + 1);
  assert.equal(resolveSelection(page, selectRecord('scope', saved.id, 'details'), 'scope'), saved);
  const updated = { id: 'two', name: 'edited' };
  const replaced = upsertVisibleRecord(page, updated);
  assert.equal(replaced.length, page.length);
  assert.equal(replaced.filter(row => row.id === 'two').length, 1);
  assert.equal(resolveSelection(replaced, selectRecord('scope', 'two'), 'scope'), updated);
});

test('navigation requires explicit confirmation for drafts and is blocked during writes', () => {
  assert.equal(draftNavigationDecision(false, false), 'allow');
  assert.equal(draftNavigationDecision(true, false), 'confirm');
  assert.equal(draftNavigationDecision(true, true), 'block');
  assert.equal(draftNavigationDecision(false, true), 'block');
  assert.equal(invoiceCommands('posted', true, true).view, false);
  assert.equal(invoiceCommands('posted', true, true).print, false);
});
