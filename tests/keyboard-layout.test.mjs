import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyboardViewportHeight, compactKeyboardHeader } from '../src/components/keyboardLayout.ts';
test('mobile keyboard shrinks the editable viewport and compacts the toolbar', () => {
  const size = keyboardViewportHeight({layoutHeight: 780, visibleHeight: 410, width: 390, scale: 1, editing: true});
  assert.equal(size, 410);
  assert.equal(compactKeyboardHeader(size !== null, 390, size), true);
  assert.equal(keyboardViewportHeight({layoutHeight: 780, visibleHeight: 780, width: 390, scale: 1, editing: true}), null);
  assert.equal(compactKeyboardHeader(false, 390, 780), false);
});
test('desktop, pinch zoom, address bar and non-editable focus retain normal layout', () => {
  const base = {layoutHeight: 780, visibleHeight: 410, width: 390, scale: 1, editing: true};
  for (const change of [{width: 1200}, {scale: 1.5}, {visibleHeight: 730}, {editing: false}, {visibleHeight: 0}])
    assert.equal(keyboardViewportHeight({...base, ...change}), null);
});
test('all record editors and login share platform-aware keyboard scroll behavior', () => {
  const files = ['App.tsx','src/products/ProductScreen.tsx','src/masterData/MasterDataScreen.tsx',
    'src/sales/SalesScreen.tsx','src/debts/DebtsScreen.tsx','src/company/ProfileScreen.tsx','src/company/WorkersScreen.tsx',
    'src/expenses/ExpensesScreen.tsx','src/support/SupportScreen.tsx','src/superAdmin/SuperAdminScreen.tsx'];
  for (const file of files) assert.match(readFileSync(new URL('../'+file,import.meta.url),'utf8'), /\.\.\.keyboardScrollProps/,file);
  const config = JSON.parse(readFileSync(new URL('../app.json',import.meta.url),'utf8'));
  assert.equal(config.expo.android.softwareKeyboardLayoutMode,'resize');
});
