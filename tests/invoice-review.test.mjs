import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { invoiceReviewIssue, resolveBarcodeMatches } from '../src/sales/invoiceReview.ts';

const lines=[{quantity:2,unitPrice:35000,discount:0},{quantity:1,unitPrice:10000,discount:0}];
const base={lines,invoiceDiscount:0,paid:0,paymentEntered:false,paymentMethod:'cash',hasCustomer:false};

test('review does not record cash automatically; anonymous full payment succeeds only when explicitly selected',()=>{
  assert.match(invoiceReviewIssue(base),/حدد المبلغ المستلم/);
  assert.equal(invoiceReviewIssue({...base,paymentEntered:true,paid:80000}),null);
  assert.match(invoiceReviewIssue({...base,paymentEntered:true,paid:30000}),/عميل/);
  assert.equal(invoiceReviewIssue({...base,paymentEntered:true,paid:30000,hasCustomer:true}),null);
  assert.equal(invoiceReviewIssue({...base,paymentEntered:true,paid:80000,paymentMethod:'transfer'}),null);
});
test('credit must have a customer and cannot have a positive collected amount with debt-only method',()=>{
  assert.match(invoiceReviewIssue({...base,paymentEntered:true,paymentMethod:'debt'}),/عميل/);
  assert.equal(invoiceReviewIssue({...base,paymentEntered:true,paymentMethod:'debt',hasCustomer:true}),null);
  assert.match(invoiceReviewIssue({...base,paymentEntered:true,paymentMethod:'debt',hasCustomer:true,paid:1}),/بدون دفعة/);
});
test('incomplete quantity and excess discounts block final confirmation rather than silently dropping a line',()=>{
  const ready={...base,paymentEntered:true,paid:80000};
  for(const quantity of [0,NaN,-1,1.5,Number.MAX_SAFE_INTEGER+1])
    assert.ok(invoiceReviewIssue({...ready,lines:[...lines,{quantity,unitPrice:1000,discount:0}]}));
  assert.ok(invoiceReviewIssue({...ready,invoiceDiscount:80001}));
  assert.ok(invoiceReviewIssue({...ready,lines:[{quantity:1,unitPrice:1,discount:2}]}));
  assert.ok(invoiceReviewIssue({...ready,paid:NaN}));
});
test('barcode uses exact stored value, preserves leading zero and flags multiple matching products',()=>{
  const products=[{id:'a',input:{barcode:'0012345678905'}},{id:'b',input:{barcode:'12345678905'}},{id:'c',input:{barcode:'QRABC-1'}},{id:'d',input:{barcode:'0012345678905'}}];
  assert.deepEqual(resolveBarcodeMatches(products,'0012345678905').map(p=>p.id),['a','d']);
  assert.deepEqual(resolveBarcodeMatches(products,'12345678905').map(p=>p.id),['b']);
  assert.deepEqual(resolveBarcodeMatches(products,' QRABC-1 ').map(p=>p.id),['c']);
  assert.deepEqual(resolveBarcodeMatches(products,'1234'),[]);
});
test('source has one explicit final-save entry point, review guard and repeatable scanner lifetime',()=>{
  const source=readFileSync(new URL('../src/sales/SalesScreen.tsx',import.meta.url),'utf8');
  assert.equal((source.match(/onPress=\{\(\) => void saveSale\(\)\}/g)||[]).length,1);
  assert.match(source,/if \(saveSaleLock\.current \|\| !checkoutOpen \|\| checkoutIssue \|\| !mayReview\) return/);
  assert.match(source,/\{scannerOpen && <BarcodeScannerModal/);
  assert.match(source,/const invoiceLines = products\.filter\(product => Object\.prototype\.hasOwnProperty\.call\(quantities, product\.id\)\)/);
  assert.match(readFileSync(new URL('../src/products/ProductScreen.tsx',import.meta.url),'utf8'),/\{scannerOpen && <BarcodeScannerModal/);
  const scanner=readFileSync(new URL('../src/components/BarcodeScannerModal.tsx',import.meta.url),'utf8');
  assert.match(scanner,/if \(handledRef\.current \|\| !visible\) return/);
  assert.match(scanner,/onPress=\{\(\) => handleValue\(manual\)\}/);
});
