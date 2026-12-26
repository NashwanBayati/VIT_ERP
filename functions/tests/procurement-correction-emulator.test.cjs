const test=require('node:test');const assert=require('node:assert/strict');
const {initializeApp,deleteApp}=require('firebase-admin/app');const {getFirestore}=require('firebase-admin/firestore');
const {executeFinancialCommand}=require('../lib/financeCommands.js');const {todayBaghdad}=require('../lib/procurementPolicy.js');
const projectId='demo-vit-finance',emulator=Boolean(process.env.FIRESTORE_EMULATOR_HOST&&process.env.FIREBASE_AUTH_EMULATOR_HOST);
if(process.env.VIT_REQUIRE_PROCUREMENT_CORRECTION_EMULATOR==='1'&&!emulator)throw new Error('Procurement requires synthetic emulators, no production fallback');

test('procurement correction emulator: real documents, partial stock receipt, linked bill/AP, actual payments, corrections, idempotency and tenant authorization',{skip:!emulator},async()=>{
 const admin=initializeApp({projectId},'test-procurement-correction'),db=getFirestore(admin);const firebase=require('firebase/app'),authSdk=require('firebase/auth'),fs=require('firebase/firestore'),clients=[];
 async function client(name){const app=firebase.initializeApp({projectId,apiKey:'demo',appId:'demo'},`proc-correction-${name}`);const auth=authSdk.getAuth(app);authSdk.connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});const uid=(await authSdk.createUserWithEmailAndPassword(auth,`${name}-proc-correction@example.test`,'testpass1234')).user.uid;const store=fs.getFirestore(app);const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');fs.connectFirestoreEmulator(store,host,Number(port));clients.push({app,store});return{uid,store};}
 try{
  const owner=await client('owner'),warehouse=await client('warehouse'),outsider=await client('outsider');const companyId='proc_correction_shop',otherId='proc_correction_other',shop=db.collection('companies').doc(companyId),other=db.collection('companies').doc(otherId),date=todayBaghdad();
  const read=async(c,id)=>(await shop.collection(c).doc(id).get()).data();const size=async c=>(await shop.collection(c).get()).size;
  const id=name=>`proc-correction-test-${name}-1234567890`;const command=(name,body,uid=owner.uid,company=companyId)=>executeFinancialCommand(db,uid,{companyId:company,requestId:id(name),...body});
  const order=(name,patch={})=>command(name,{kind:'purchaseOrderCreate',supplierId:'supplier',warehouseId:'wh',orderDate:date,items:[{productId:'p1',quantity:10,unitPrice:7000}],...patch});
  const approve=(name,po,revision=po.revision)=>command(name,{kind:'purchaseOrderApprove',orderId:po.orderId,expectedRevision:revision});
  const receive=(name,po,revision,qty)=>command(name,{kind:'purchaseReceipt',orderId:po.orderId,expectedRevision:revision,receiptDate:date,items:[{lineId:'line-001',quantity:qty}]});
  const bill=(name,receipts,patch={})=>command(name,{kind:'supplierInvoice',supplierId:'supplier',vendorInvoiceNumber:'VN-٠٠١',invoiceDate:date,dueDate:date,items:receipts.map(r=>({receiptId:r.receiptId,lineId:'line-001',receiptRevision:1,quantity:r.qty,unitPrice:7000,discount:0})),...patch});
  await shop.set({name:'Synthetic procurement',status:'active',currency:'IQD'});await other.set({name:'Other synthetic',status:'active'});
  await shop.collection('members').doc(owner.uid).set({role:'owner',status:'active'});await shop.collection('members').doc(warehouse.uid).set({role:'warehouse',status:'active',permissions:{inventory:true}});await other.collection('members').doc(outsider.uid).set({role:'owner',status:'active'});
  await shop.collection('suppliers').doc('supplier').set({name:'Synthetic supplier',status:'active'});await shop.collection('suppliers').doc('inactive').set({name:'Inactive supplier',status:'inactive'});
  await shop.collection('warehouses').doc('wh').set({name:'Warehouse',status:'active'});
  for(const product of ['p1','p2','p3'])await shop.collection('products').doc(product).set({name:product,unit:'قطعة',sku:'101',status:'active',salePrice:9000,purchasePrice:6000});
  await shop.collection('products').doc('service').set({name:'Service',unit:'خدمة',itemType:'service',status:'active'});
  await shop.collection('warehouseStock').doc('wh_p1').set({warehouseId:'wh',productId:'p1',quantity:5});
  await shop.collection('financeControl').doc('config').set({mode:'server-v2',activatedAt:new Date()});
  await assert.rejects(order('disabled'),/غير مفعّلة/);await shop.collection('financeControl').doc('config').update({procurementMvpEnabled:true});
  await assert.rejects(order('inactive',{supplierId:'inactive'}),/غير متاح/);await assert.rejects(order('service',{items:[{productId:'service',quantity:1,unitPrice:1}]}),/الخدمات/);
  await assert.rejects(command('forbidden',{kind:'purchaseOrderCreate',supplierId:'supplier',warehouseId:'wh',orderDate:date,items:[{productId:'p1',quantity:10,unitPrice:7000}]},warehouse.uid),{code:'permission-denied'});
  await assert.rejects(command('other',{kind:'purchaseOrderCreate',supplierId:'supplier',warehouseId:'wh',orderDate:date,items:[{productId:'p1',quantity:10,unitPrice:7000}]},owner.uid,otherId),{code:'permission-denied'});
  const po=await order('po-main');assert.equal(po.status,'draft');assert.equal((await read('warehouseStock','wh_p1')).quantity,5);assert.equal(await size('supplierInvoices'),0);assert.equal(await size('goodsReceipts'),0);
  assert.deepEqual(await order('po-main'),po);await assert.rejects(order('po-main',{note:'changed'}),{code:'already-exists'});
  await assert.rejects(receive('draft-receive',po,1,1),/غير قابل/);
  const edited=await command('edit',{kind:'purchaseOrderUpdate',orderId:po.orderId,expectedRevision:1,supplierId:'supplier',warehouseId:'wh',orderDate:date,items:[{productId:'p1',quantity:10,unitPrice:7000}],note:'edited draft'});assert.equal(edited.revision,2);
  await assert.rejects(approve('stale-approve',po,1),/تغير السجل/);const ok=await approve('approve',po,2);assert.equal(ok.status,'approved');assert.equal((await read('warehouseStock','wh_p1')).quantity,5);
  await assert.rejects(receive('overreceive',po,3,11),/تتجاوز/);
  const r1=await receive('receive1',po,3,6);assert.equal(r1.orderStatus,'partially_received');assert.equal((await read('warehouseStock','wh_p1')).quantity,11);assert.equal(await size('supplierInvoices'),0);assert.equal(await size('payments'),0);
  assert.deepEqual(await receive('receive1',po,3,6),r1);assert.equal((await read('warehouseStock','wh_p1')).quantity,11);await assert.rejects(receive('stale-receive',po,3,1),/تغير السجل/);
  const r2=await receive('receive2',po,4,4);assert.equal(r2.orderStatus,'received');assert.equal((await read('warehouseStock','wh_p1')).quantity,15);
  assert.equal(await size('goodsReceipts'),2);assert.equal(await size('inventoryMovements'),2);
  const movement=(await shop.collection('inventoryMovements').get()).docs.map(x=>x.data());assert.equal(movement.reduce((s,x)=>s+x.quantity,0),10);assert.ok(movement.every(x=>x.type==='purchase_receipt'&&x.afterQuantity-x.beforeQuantity===x.quantity));
  await assert.rejects(command('cancel-received',{kind:'purchaseOrderCancel',orderId:po.orderId,expectedRevision:5,reason:'wrong'}),/لا يمكن إلغاء/);
  await assert.rejects(bill('overbill',[{...r1,qty:7}]),/تتجاوز/);
  const invoice=await bill('bill-main',[{...r1,qty:6},{...r2,qty:4}]);assert.equal(invoice.total,70000);assert.equal(invoice.remainingAmount,70000);assert.equal((await read('warehouseStock','wh_p1')).quantity,15);assert.equal(await size('supplierPayments'),0);
  assert.deepEqual(await bill('bill-main',[{...r1,qty:6},{...r2,qty:4}]),invoice);assert.equal(await size('supplierInvoices'),1);
  await assert.rejects(bill('duplicate-number',[{...r1,qty:1}],{vendorInvoiceNumber:'  vn-001  '}),/مسجل مسبقاً/);
  await assert.rejects(bill('double-bill',[{...r1,qty:1}],{vendorInvoiceNumber:'VN-2',items:[{receiptId:r1.receiptId,lineId:'line-001',receiptRevision:2,quantity:1,unitPrice:7000}]}),/تتجاوز/);
  await assert.rejects(command('reverse-billed',{kind:'purchaseReceiptReverse',receiptId:r1.receiptId,expectedRevision:2,reason:'not allowed'}),/مفوتر/);
  await assert.rejects(command('false-payment',{kind:'supplierPayment',invoiceId:invoice.invoiceId,expectedRevision:1,amount:25000,method:'transfer',confirmedActual:false}),/فعلياً/);
  const pay=name=>command(name,{kind:'supplierPayment',invoiceId:invoice.invoiceId,expectedRevision:1,amount:25000,method:'transfer',confirmedActual:true,note:'Actual bank payment reference'});
  const p1=await pay('payment');assert.equal(p1.remainingAmount,45000);assert.equal(p1.paidAmount,25000);assert.deepEqual(await pay('payment'),p1);
  const paidRecord=await read('supplierPayments',p1.paymentId);assert.equal(paidRecord.direction,'supplier');assert.equal(paidRecord.method,'transfer');assert.equal(paidRecord.confirmedActual,true);assert.equal(await size('payments'),0);
  await assert.rejects(command('overpay',{kind:'supplierPayment',invoiceId:invoice.invoiceId,expectedRevision:2,amount:45001,method:'cash',confirmedActual:true}),/أكبر/);
  const race=await Promise.allSettled(['pay-race1','pay-race2'].map(name=>command(name,{kind:'supplierPayment',invoiceId:invoice.invoiceId,expectedRevision:2,amount:30000,method:'cash',confirmedActual:true})));assert.equal(race.filter(x=>x.status==='fulfilled').length,1);assert.equal(race.filter(x=>x.status==='rejected').length,1);
  assert.equal((await read('supplierInvoiceStates',invoice.invoiceId)).remainingAmount,15000);assert.equal((await read('supplierInvoices',invoice.invoiceId)).total,70000);assert.equal((await read('supplierInvoices',invoice.invoiceId)).paidAmount,undefined);
  assert.equal((await read('products','p1')).purchasePrice,6000);assert.equal(await size('supplierPayments'),2);
  // Unbilled reversal restores physical quantity/order, not AP or money.
  const po2=await order('po-reverse',{items:[{productId:'p2',quantity:2,unitPrice:6000}]});await approve('approve-reverse',po2);const rr=await receive('receive-reverse',po2,2,2);assert.equal((await read('warehouseStock','wh_p2')).quantity,2);
  const reverse=()=>command('reverse-unbilled',{kind:'purchaseReceiptReverse',receiptId:rr.receiptId,expectedRevision:1,reason:'Mistaken receipt, stock physically present'});
  const rev=await reverse();assert.equal(rev.orderStatus,'approved');assert.deepEqual(await reverse(),rev);assert.equal((await read('warehouseStock','wh_p2')).quantity,0);assert.equal((await read('goodsReceiptStates',rr.receiptId)).status,'reversed');assert.equal((await read('goodsReceipts',rr.receiptId)).items[0].quantity,2);assert.equal(await size('supplierInvoices'),1);
  // Concurrent receipts cannot exceed ordered quantity or stale version.
  const po3=await order('po-race',{items:[{productId:'p3',quantity:3,unitPrice:6000}]});await approve('approve-race',po3);const raced=await Promise.allSettled(['receipt-race1','receipt-race2'].map(name=>receive(name,po3,2,2)));assert.equal(raced.filter(x=>x.status==='fulfilled').length,1);assert.equal((await read('warehouseStock','wh_p3')).quantity,2);
  const close=await command('close-remainder',{kind:'purchaseOrderClose',orderId:po3.orderId,expectedRevision:3,reason:'Supplier cancels remaining'});assert.equal(close.status,'closed');await assert.rejects(receive('closed-receive',po3,4,1),/غير قابل/);
  const po4=await order('po-cancel');await command('cancel-draft',{kind:'purchaseOrderCancel',orderId:po4.orderId,expectedRevision:1,reason:'Not ordered'});await assert.rejects(approve('cancelled-approve',po4,2),/ليس مسودة/);
  // Corrections remain separately gated, and original documents are immutable.
  const creditInput={kind:'supplierCredit',invoiceId:invoice.invoiceId,expectedRevision:3,date,reason:'Supplier issued actual credit note',vendorCreditNumber:'CN-A',creditAmount:42000,confirmedVendorCredit:true,items:[{receiptId:r1.receiptId,lineId:'line-001',quantity:6,physicallyReturned:true}]};
  await assert.rejects(command('correction-disabled',creditInput),/غير مفعّلة/);
  await shop.collection('financeControl').doc('config').update({procurementCorrectionsEnabled:true});
  await assert.rejects(command('credit-unauthorized',creditInput,warehouse.uid),{code:'permission-denied'});
  await assert.rejects(command('credit-mismatch',{...creditInput,creditAmount:43000}),/لا تطابق/);
  await shop.collection('warehouseStock').doc('wh_p1').update({quantity:5});await assert.rejects(command('credit-insufficient-stock',creditInput),/لا يكفي/);assert.equal(await size('supplierCredits'),0);await shop.collection('warehouseStock').doc('wh_p1').update({quantity:15});
  const c1=await command('credit-physical',creditInput);assert.equal(c1.remainingAmount,0);assert.equal(c1.supplierCreditBalance,27000);assert.equal((await read('warehouseStock','wh_p1')).quantity,9);assert.equal((await read('supplierInvoices',invoice.invoiceId)).total,70000);
  assert.deepEqual(await command('credit-physical',creditInput),c1);assert.equal((await read('warehouseStock','wh_p1')).quantity,9);
  await assert.rejects(command('credit-number-again',{...creditInput,expectedRevision:4}),/مسجل مسبقاً/);
  await assert.rejects(command('credit-overqty',{...creditInput,expectedRevision:4,vendorCreditNumber:'CN-B',items:[{...creditInput.items[0],quantity:1}],creditAmount:7000}),/تتجاوز/);
  const c2input={...creditInput,expectedRevision:4,vendorCreditNumber:'CN-B',creditAmount:7000,items:[{receiptId:r2.receiptId,lineId:'line-001',quantity:1,physicallyReturned:false}]};
  const c2=await command('credit-no-stock',c2input);assert.equal(c2.supplierCreditBalance,34000);assert.equal((await read('warehouseStock','wh_p1')).quantity,9);
  const originalCorrection={kind:'supplierPaymentCorrection',invoiceId:invoice.invoiceId,paymentId:p1.paymentId,expectedRevision:5,date,reason:'Erroneous recording evidenced',amount:25000,method:'transfer',confirmedErroneousRecord:true};
  await assert.rejects(command('correction-wrong-tender',{...originalCorrection,method:'cash'}),/لا يطابق/);
  const corrected=await command('correct-payment',originalCorrection);assert.equal(corrected.paidAmount,30000);assert.equal(corrected.supplierCreditBalance,9000);assert.equal((await read('supplierPayments',p1.paymentId)).amount,25000);assert.deepEqual(await command('correct-payment',originalCorrection),corrected);
  await assert.rejects(command('correct-again',{...originalCorrection,expectedRevision:6}),/مصَححة|مصححة/);
  const money={kind:'supplierRefund',invoiceId:invoice.invoiceId,expectedRevision:6,date,reason:'Actual received via bank',amount:3000,method:'transfer',confirmedActual:true};
  await assert.rejects(command('refund-excess',{...money,amount:9001}),/يتجاوز/);
  const actual=await command('actual-refund',money);assert.equal(actual.supplierCreditBalance,6000);assert.equal(actual.refundedAmount,3000);assert.equal(actual.remainingAmount,0);assert.deepEqual(await command('actual-refund',money),actual);
  const secondPayment=race.find(x=>x.status==='fulfilled').value;await assert.rejects(command('refund-blocks-correction',{...originalCorrection,paymentId:secondPayment.paymentId,expectedRevision:7,amount:30000,method:'cash'}),/مراجعة محاسبية/);
  // A concurrent credit cannot consume the same remaining line twice.
  const concurrent={...c2input,expectedRevision:7,creditAmount:7000,items:[{receiptId:r2.receiptId,lineId:'line-001',quantity:1,physicallyReturned:false}]};
  const creditRace=await Promise.allSettled(['CN-R1','CN-R2'].map(v=>command(v,{...concurrent,vendorCreditNumber:v})));assert.equal(creditRace.filter(x=>x.status==='fulfilled').length,1);assert.equal(creditRace.filter(x=>x.status==='rejected').length,1);
  // Vendor refund concurrent revision and balance cannot overpay.
  const concurrentRefund={...money,expectedRevision:8,amount:10000};
  const refundRace=await Promise.allSettled(['refund-race1','refund-race2'].map(v=>command(v,concurrentRefund)));assert.equal(refundRace.filter(x=>x.status==='fulfilled').length,1);
  for(const [name,docId] of [['supplierCredits',c1.creditId],['supplierRefunds',actual.refundId],['supplierPaymentCorrections',p1.paymentId]]){const ref=fs.doc(owner.store,'companies',companyId,name,docId);assert.ok((await fs.getDocFromServer(ref)).exists());await assert.rejects(fs.setDoc(ref,{forged:true},{merge:true}),{code:'permission-denied'});await assert.rejects(fs.getDocFromServer(fs.doc(outsider.store,'companies',companyId,name,docId)),{code:'permission-denied'});await assert.rejects(fs.getDocFromServer(fs.doc(warehouse.store,'companies',companyId,name,docId)),{code:'permission-denied'});}
  // New server documents are owner/admin-readable but never client-writable, including vendor keys.
  for(const [collection,docId] of [['purchaseOrders',po.orderId],['goodsReceipts',r1.receiptId],['goodsReceiptStates',r1.receiptId],['supplierInvoices',invoice.invoiceId],['supplierInvoiceStates',invoice.invoiceId],['supplierPayments',p1.paymentId]]){
    const ref=fs.doc(owner.store,'companies',companyId,collection,docId);assert.ok((await fs.getDocFromServer(ref)).exists());await assert.rejects(fs.setDoc(ref,{forged:true},{merge:true}),{code:'permission-denied'});
    await assert.rejects(fs.getDocFromServer(fs.doc(warehouse.store,'companies',companyId,collection,docId)),{code:'permission-denied'});
    await assert.rejects(fs.getDocFromServer(fs.doc(outsider.store,'companies',companyId,collection,docId)),{code:'permission-denied'});
  }
  await assert.rejects(fs.setDoc(fs.doc(owner.store,'companies',companyId,'supplierInvoiceKeys','forged'),{invoiceId:'wrong'}),{code:'permission-denied'});
 }finally{for(const {app,store} of clients){await fs.terminate(store);await firebase.deleteApp(app);}await deleteApp(admin);}
});
