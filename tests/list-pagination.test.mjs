import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cursorPage, mergeRows, pageCaption } from '../src/components/listPagination.ts';

const docs = Array.from({ length: 151 }, (_, i) => ({ id: `row-${i + 1}`, name: i === 149 ? 'اسم مطلوب' : `سجل ${i + 1}` }));
const read = after => {
  const start = after ? docs.findIndex(d => d.id === after) + 1 : 0;
  return cursorPage(docs.slice(start, start + 51), 50, d => d, d => d.id);
};
test('lookahead is not skipped and every record after the old first-page cap is reachable', () => {
  let loaded = [], cursor = null, calls = 0;
  do {
    const page = read(cursor); calls++; loaded = mergeRows(loaded, page.records, r => r.id); cursor = page.next;
  } while (cursor);
  assert.equal(calls, 4);
  assert.deepEqual(loaded, docs);
  assert.equal(loaded.find(r => r.name === 'اسم مطلوب').id, 'row-150');
});
test('exact page and empty page finish without phantom cursor', () => {
  assert.equal(cursorPage(docs.slice(0, 50), 50, d => d, d => d.id).next, null);
  assert.deepEqual(cursorPage([], 50, d => d, d => d.id), { records: [], next: null });
});
test('page overlap preserves unique identity and updates an existing item rather than duplicating it', () => {
  const first = [{ id: 'a', name: 'before' }, { id: 'b', name: 'second' }];
  const next = [{ id: 'a', name: 'after' }, { id: 'c', name: 'third' }];
  assert.deepEqual(mergeRows(first, next, row => row.id), [{ id: 'a', name: 'after' }, first[1], next[1]]);
});
test('search and count distinguish partial coverage from exhausted pages', () => {
  assert.match(pageCaption(0, 50, true, true), /تابع البحث/);
  assert.match(pageCaption(0, 50, true, true), /0 من 50 سجل محمّل/);
  assert.doesNotMatch(pageCaption(0, 50, false, true), /تابع البحث/);
  assert.match(pageCaption(50, 50, true, false), /توجد سجلات إضافية/);
});
