import test from 'node:test';
import assert from 'node:assert/strict';
import {parseInteger,draftAmounts,checkDate,buildOrderBody,buildReceiptBody,buildBillBody,buildPaymentBody,makeOrderDraft} from '../src/procurement/procurementModel.ts';
const day='2025-01-02';
const line={lineId:'l1',productId:'p1',productName:'صنف',sku:'P1',unit:'قطعة',quantity:5,receivedQty:2,unitPrice:1000,discount:50,gross:5000,total:4950};
const order={id:'o1',date:day,kind:'order',supplierId:'s1',supplierName:'مورد',warehouseId:'w1',warehouseName:'مخزن',status:'partially_received',revision:3,items:[line],note:''};
const receipt={id:'r1',kind:'receipt',status:'posted',supplierId:'s1',revision:4,items:[{...line,quantity:3,billedQty:1,expectedUnitPrice:1000}]};
const invoice={id:'i1',kind:'invoice',status:'partial',remainingAmount:1800,revision:6};
test('Arabic integer quantities and exact IQD discounts',()=>{
  assert.equal(parseInteger('١٢'),12);assert.equal(parseInteger('۱۲'),12);
  for(const invalid of ['-2','1.5','2e5','9007199254740992',''])assert.throws(()=>parseInteger(invalid));
  assert.deepEqual(draftAmounts('٣','١٠٠٠','٥٠'),{quantity:3,unitPrice:1000,discount:50,gross:3000,total:2950});
  assert.throws(()=>draftAmounts('1','10','11'));assert.throws(()=>checkDate('2025-02-30'));
});
test('order excludes its existing financial projection and disallows duplicate items',()=>{
  const draft=makeOrderDraft(order);const result=buildOrderBody(draft,order);
  assert.equal(result.kind,'purchaseOrderUpdate');assert.equal(result.expectedRevision,3);
  assert.deepEqual(result.items,[{productId:'p1',quantity:5,unitPrice:1000,discount:50}]);
  assert.throws(()=>buildOrderBody({...draft,items:[...draft.items,...draft.items]},order));
});
test('receipt does not over-receive, post debt or infer payment',()=>{
  const body=buildReceiptBody(order,{l1:'٣'},day,'actual delivery');
  assert.deepEqual(body.items,[{lineId:'l1',quantity:3}]);assert.equal(body.expectedRevision,3);
  assert.equal(body.amount,undefined);assert.throws(()=>buildReceiptBody(order,{l1:'4'},day,''));
  assert.throws(()=>buildReceiptBody({...order,status:'draft'},{l1:'1'},day,''));
});
test('bill posts only actual price and available received quantity, separate discount',()=>{
  const draft={vendorNumber:'  INV 123 ',date:day,dueDate:'2025-02-01',discount:'١٠٠',note:'',lines:{l1:{quantity:'2',unitPrice:'1200',discount:'50'}}};
  const body=buildBillBody(receipt,draft);
  assert.equal(body.vendorInvoiceNumber,'INV 123');assert.equal(body.discount,100);
  assert.deepEqual(body.items,[{receiptId:'r1',lineId:'l1',receiptRevision:4,quantity:2,unitPrice:1200,discount:50}]);
  assert.throws(()=>buildBillBody(receipt,{...draft,lines:{l1:{...draft.lines.l1,quantity:'3'}}}));
  assert.throws(()=>buildBillBody(receipt,{...draft,discount:'3000'}));
});
test('supplier payment demands explicit actual-payment confirmation and a valid outstanding amount',()=>{
  assert.throws(()=>buildPaymentBody(invoice,'500','cash','',false));assert.throws(()=>buildPaymentBody(invoice,'1801','cash','',true));assert.throws(()=>buildPaymentBody(invoice,'500',undefined,'',true));
  assert.deepEqual(buildPaymentBody(invoice,'١٨٠٠','transfer','reference',true),{kind:'supplierPayment',invoiceId:'i1',expectedRevision:6,method:'transfer',amount:1800,confirmedActual:true,note:'reference'});
});
