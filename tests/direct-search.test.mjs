import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundedDirectSearch, exact, prefix, prefixUpperBound, phoneSearchTerms, searchableText, DIRECT_SEARCH_CAP } from '../src/components/directSearchModel.ts';

test('prefix range includes real Unicode suffixes including supplementary characters', () => {
  const term = 'علي';
  const upper = prefixUpperBound(term);
  assert.ok(Buffer.compare(Buffer.from(term + '😀'), Buffer.from(upper)) < 0);
  assert.ok(Buffer.compare(Buffer.from(term + 'أب'), Buffer.from(upper)) < 0);
  assert.equal(prefixUpperBound('a\u{10ffff}'), 'b');
  assert.equal(prefixUpperBound('\u{10ffff}'), null);
  assert.equal(prefixUpperBound('\ud7ff'), '\ue000');
});
test('exact stored phone variants respect Iraqi local and international contact formatting without changing existing duplicate logic', () => {
  const q = phoneSearchTerms('+964 770 123 4567', '+964 770 123 4567','9647701234567');
  assert.deepEqual(q, ['+964 770 123 4567','9647701234567','+9647701234567','009647701234567','07701234567']);
  assert.equal(phoneSearchTerms('+49 170 1234567','+49 170 1234567','491701234567').some(x => x.startsWith('07')), false);
});
test('exact lookup runs before prefix and finds a record outside original page', async () => {
  const rows = Array.from({length:151}, (_,i)=>({id:String(i), sku:String(1000+i), barcode:`bar-${i}`, name:`منتج ${i}`}));
  const calls = [];
  const result = await boundedDirectSearch([exact('sku',['1150']),exact('barcode',['1150']),prefix('name','1150')],async (filter,max)=>{
    calls.push([filter.field,max]);
    return rows.filter(row => filter.match === 'exact' ? filter.values.includes(row[filter.field]) : row[filter.field].startsWith(filter.values[0])).slice(0,max);
  },row=>row.id);
  assert.deepEqual(calls,[['sku',50],['barcode',49],['name',49]]);
  assert.deepEqual(result.records,[rows[150]]);
  assert.equal(result.limited,false);
});
test('shared budget caps total fetched documents across query branches, including duplicate hits', async () => {
  let returned = 0;
  const calls = [];
  const result = await boundedDirectSearch([exact('sku',['1']),exact('barcode',['1']),prefix('name','1')],async (filter,max)=>{
    calls.push(max);
    const rows = filter.field === 'sku' ? [{id:'a'},{id:'b'}] : Array.from({length:max},(_,i)=>({id:i===0?'a':String(i)}));
    returned += rows.length; return rows;
  },row=>row.id);
  assert.equal(returned,DIRECT_SEARCH_CAP);
  assert.deepEqual(calls,[50,48]);
  assert.equal(result.records.length,49);
  assert.equal(result.limited,true);
});
test('empty input triggers zero queries; long search terms cannot be silently truncated', async () => {
  let calls=0;
  const out=await boundedDirectSearch([exact('name',['']),prefix('name','')],async()=>{calls++;return[]},row=>row.id);
  assert.equal(calls,0); assert.deepEqual(out,{records:[],limited:false});
  assert.equal(searchableText('  العراقي '),'العراقي');
  assert.throws(()=>searchableText('س'.repeat(121)));
});
