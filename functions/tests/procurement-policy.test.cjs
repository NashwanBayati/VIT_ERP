const test=require('node:test');const assert=require('node:assert/strict');
const {parseProcurementCommand,normalizeVendorNumber,lineAmounts,summarizeLines,canExecuteProcurement,isProcurementCommand}=require('../lib/procurementPolicy.js');
const base={companyId:'shop',requestId:'request-1234567890123456'},date='2025-01-01';
const order={...base,kind:'purchaseOrderCreate',supplierId:'supplier',warehouseId:'wh',orderDate:date,items:[{productId:'p1',quantity:10,unitPrice:7000}]};
test('procurement policy requires active administrator, real command names, bounded unique rows and safe integer amounts',()=>{
 assert.equal(canExecuteProcurement({status:'active',role:'owner'}),true);assert.equal(canExecuteProcurement({status:'active',role:'admin'}),true);
 for(const actor of [{status:'inactive',role:'owner'},{status:'active',role:'warehouse',permissions:{inventory:true}},{status:'active',role:'accounting',permissions:{sales:true}}])assert.equal(canExecuteProcurement(actor),false);
 assert.equal(isProcurementCommand(order),true);assert.equal(isProcurementCommand({...base,kind:'supplierCredit'}),false);
 assert.equal(parseProcurementCommand(order).items[0].discount,0);
 for(const items of [[...order.items,...order.items],[{productId:'p1',quantity:0,unitPrice:7000}],[{productId:'p1',quantity:1,unitPrice:1,discount:2}],[{productId:'p1',quantity:2,unitPrice:Number.MAX_SAFE_INTEGER}]])assert.throws(()=>parseProcurementCommand({...order,items}));
 assert.throws(()=>parseProcurementCommand({...order,supplierId:'../wrong'}));assert.throws(()=>parseProcurementCommand({...order,requestId:'short'}));
});
test('vendor reference normalization detects equivalent Arabic/Latin digits, case, and spacing while preserving original',()=>{
 assert.deepEqual(normalizeVendorNumber('  Inv-٠٠١  A '),{original:'Inv-٠٠١  A',normalized:'inv-001 a'});
 assert.equal(normalizeVendorNumber('INV-001 A').normalized,normalizeVendorNumber('Inv-۰۰۱  A').normalized);
 assert.throws(()=>normalizeVendorNumber('ABC\u200d001'));assert.throws(()=>normalizeVendorNumber(''));
});
test('receipt and bill quantity input, exact discounts, revisions and due dates are guarded',()=>{
 const receipt={...base,kind:'purchaseReceipt',orderId:'order',expectedRevision:2,receiptDate:date,items:[{lineId:'line-001',quantity:6}]};assert.equal(parseProcurementCommand(receipt).items[0].quantity,6);
 assert.throws(()=>parseProcurementCommand({...receipt,items:[...receipt.items,...receipt.items]}));assert.throws(()=>parseProcurementCommand({...receipt,expectedRevision:0}));
 const bill={...base,kind:'supplierInvoice',supplierId:'supplier',vendorInvoiceNumber:'VN-1',invoiceDate:date,dueDate:'2025-01-02',items:[{receiptId:'r1',lineId:'line-001',receiptRevision:1,quantity:6,unitPrice:7000,discount:1000}],discount:2000};
 assert.equal(parseProcurementCommand(bill).normalizedVendorNumber,'vn-1');assert.deepEqual(summarizeLines([lineAmounts(6,7000,1000)],2000),{subtotal:42000,lineDiscount:1000,invoiceDiscount:2000,discount:3000,total:39000});
 assert.throws(()=>parseProcurementCommand({...bill,dueDate:'2024-12-31'}));assert.throws(()=>parseProcurementCommand({...bill,items:[...bill.items,{...bill.items[0],lineId:'line-002',receiptRevision:2}]}));
});
test('supplier payment requires actual explicit confirmation, positive amount, and cash or transfer; unsupported credits/corrections fail',()=>{
 const payment={...base,kind:'supplierPayment',invoiceId:'bill',expectedRevision:1,amount:25000,method:'transfer',confirmedActual:true};assert.equal(parseProcurementCommand(payment).confirmedActual,true);
 for(const patch of [{confirmedActual:false},{method:'debt'},{amount:0},{amount:-1},{kind:'supplierRefund'},{kind:'supplierInvoiceDelete'}])assert.throws(()=>parseProcurementCommand({...payment,...patch}));
});
