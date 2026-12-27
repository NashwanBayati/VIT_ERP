import test from 'node:test';
import assert from 'node:assert/strict';
import { activityFromRecord, activityStorageKey, markReadIds, parseReadIds, debtReminderFromSale, negativeInvoiceMargin } from '../src/notifications/activityModel.ts';
const now = Date.UTC(2026,11,27,12), stamp = n => ({toMillis:()=>n});
const sale = {companyId:'shopA', invoiceNumber:'INV-1001', status:'posted', total:25000, createdBy:'workerA', createdAt:stamp(now-1000)};
test('committed employee sale activity is scoped, skips owners and drafts',()=>{
 assert.equal(activityFromRecord('sales','s1','shopA','owner',sale,now)?.description,'INV-1001 · 25,000 د.ع');
 assert.equal(activityFromRecord('sales','s1','shopB','owner',sale,now),null);
 assert.equal(activityFromRecord('sales','s1','shopA','workerA',sale,now),null);
 assert.equal(activityFromRecord('sales','s1','shopA','owner',{...sale,status:'draft'},now),null);
 assert.equal(activityFromRecord('sales','s1','shopA','owner',{...sale,createdAt:stamp(now-8*86400000)},now),null);
});
test('product edits use latest actor and event time, not original creator',()=>{
 const product={name:'Nike shoe', salePrice:250000,createdBy:'owner',updatedBy:'workerA',createdAt:stamp(now-2000),updatedAt:stamp(now-1000)};
 const event=activityFromRecord('products','p','shopA','owner',product,now);
 assert.equal(event.title,'تعديل منتج');assert.equal(event.actor,'workerA');
 assert.notEqual(event.id,activityFromRecord('products','p','shopA','owner',{...product,updatedAt:stamp(now)},now).id);
 assert.equal(activityFromRecord('inventoryMovements','m','shopA','owner',{createdBy:'workerA', createdAt:stamp(now), type:'sale',quantity:-2},now),null);
});
test('read state scope cannot overlap, bounded and deduplicated',()=>{
 assert.notEqual(activityStorageKey('shopA','owner'),activityStorageKey('shopB','owner'));
 assert.notEqual(activityStorageKey('shopA','owner'),activityStorageKey('shopA','worker'));
 assert.deepEqual(markReadIds(['a'],['a','b']),['a','b']);assert.deepEqual(parseReadIds('{"bad":1}'),[]);
 assert.equal(markReadIds([],Array.from({length:300},(_,i)=>String(i))).length,200);
});
test('debt reminders accept only positive unpaid posted invoices in this company with due date',()=>{
 const debt={...sale,remainingAmount:15000,dueDate:stamp(now),customerName:'Test'};
 assert.equal(debtReminderFromSale('s','shopA',debt)?.remaining,15000);
 for(const changed of [{companyId:'shopB'},{status:'returned'},{remainingAmount:0},{dueDate:null}]) assert.equal(debtReminderFromSale('s','shopA',{...debt,...changed}),null);
});

test('margin advice requires complete historical unit cost; no fabricated profit from missing or returned invoices',()=>{
 const negative = {...sale,total:100,items:[{unitCost:60,quantity:2}]};
 assert.equal(negativeInvoiceMargin('s','shopA',negative,now)?.loss,20);
 for(const changed of [{status:'returned'},{companyId:'shopB'},{items:[{quantity:2}]},{items:[{unitCost:40,quantity:2}]}]) assert.equal(negativeInvoiceMargin('s','shopA',{...negative,...changed},now),null);
});

test('deficit alerts include actual quantity, are visible for own sales, and preserve returned status',()=>{
 const shortage={...sale,items:[{productName:'حذاء نايك',itemType:'product',quantity:3,stockBefore:1,stockAfter:-2,stockOverride:true}]};
 const e=activityFromRecord('sales','s1','shopA','workerA',shortage,now);
 assert.equal(e.title,'⚠️ بيع رغم نقص الجرد');
 assert.match(e.description,/حذاء نايك · نقص الجرد 2/);
 assert.equal(activityFromRecord('stockDeficits','s1','shopA','workerA',shortage,now).id,e.id);
 assert.equal(activityFromRecord('stockDeficits','s1','shopA','owner',sale,now),null);
 assert.equal(activityFromRecord('sales','s1','shopB','owner',shortage,now),null);
 assert.match(activityFromRecord('sales','s1','shopA','owner',{...shortage,status:'returned'},now).description,/مرتجعة حالياً/);
 assert.equal(activityFromRecord('sales','s1','shopA','workerA',{...shortage,items:[{...shortage.items[0],stockAfter:-444}]},now),null);
});
