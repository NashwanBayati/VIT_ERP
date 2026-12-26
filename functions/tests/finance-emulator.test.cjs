const test=require('node:test');
const assert=require('node:assert/strict');
const {initializeApp,deleteApp}=require('firebase-admin/app');
const {getFirestore}=require('firebase-admin/firestore');
const {executeFinancialCommand}=require('../lib/financeCommands.js');
const projectId='demo-vit-finance';
const emulator=Boolean(process.env.FIRESTORE_EMULATOR_HOST&&process.env.FIREBASE_AUTH_EMULATOR_HOST);
if(process.env.VIT_REQUIRE_FINANCE_EMULATOR==='1'&&!emulator) throw new Error('Finance test needs both emulators; refusing to skip or use production');
// No application credentials or production fallback. The ordinary unit test
// job intentionally skips this suite; the dedicated emulator job runs it.
test('Finance v2 emulator: ledger, atomic stock, retry, roles, cross-tenant and direct-write rules', {skip:!emulator}, async()=>{
  // Load the actual client repository and pure invoice renderer in the same
  // synthetic authenticated session (no browser/npm transpiler dependency).
  const ts=require('typescript'), fileSystem=require('node:fs');
  const previousTs=require.extensions['.ts'];
  require.extensions['.ts']=(mod,filename)=>mod._compile(ts.transpileModule(fileSystem.readFileSync(filename,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
  }).outputText,filename);
  const {createProductRepository}=require('../../src/products/repository.ts');
  const {createSalesRepository}=require('../../src/sales/repository.ts');
  const {renderInvoiceHtml}=require('../../src/sales/invoiceDocument.ts');
  const {reserveRequest,safeFinanceScope}=require('../../src/finance/requestJournalModel.ts');
  if(previousTs)require.extensions['.ts']=previousTs;else delete require.extensions['.ts'];
  const admin=initializeApp({projectId},'test-finance');
  const db=getFirestore(admin);
  const firebase=require('firebase/app'), authSdk=require('firebase/auth'), fs=require('firebase/firestore');
  const client=firebase.initializeApp({projectId,apiKey:'demo',appId:'demo'},'finance-client');
  const auth=authSdk.getAuth(client);
  authSdk.connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
  const owner=(await authSdk.createUserWithEmailAndPassword(auth,'owner-finance@example.test','testpass1234')).user.uid;
  const firestore=fs.getFirestore(client);
  const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
  fs.connectFirestoreEmulator(firestore,host,Number(port));
  const companyId='shop_finance';
  const shop=db.collection('companies').doc(companyId);
  const legacy=db.collection('companies').doc('legacy_finance');
  const read=async(c,id)=>(await shop.collection(c).doc(id).get()).data();
  const command=(requestId,body,uid=owner)=>executeFinancialCommand(db,uid,{companyId,requestId,...body});
  const mkSale=(requestId,patch={})=>command(requestId,{kind:'sale',warehouseId:'wh',items:[{productId:'p1',quantity:2}],customerId:'cust',discount:0,paidAmount:40,paymentMethod:'transfer',invoiceDate:'2026-12-26',...patch});
  const id='id-sale-000000001-test';
  try {
    await shop.set({name:'Test Shop',status:'active',currency:'IQD'});
    await shop.collection('members').doc(owner).set({role:'owner',status:'active'});
    await shop.collection('members').doc('seller').set({role:'sales',status:'active'});
    await shop.collection('warehouses').doc('wh').set({name:'Main',status:'active'});
    await shop.collection('products').doc('p1').set({name:'Test item',unit:'piece',sku:'100',status:'active',salePrice:50,purchasePrice:20,barcode:'036000291452',barcodeKey:'gtin_00036000291452'});
    await shop.collection('barcodeSettings').doc('indexV1').set({ready:true});
    await shop.collection('barcodeIndex').doc('gtin_00036000291452').set({status:'claimed',productId:'p1'});
    await shop.collection('customers').doc('cust').set({name:'Test customer',status:'active',creditLimit:60});
    await shop.collection('warehouseStock').doc('wh_p1').set({warehouseId:'wh',productId:'p1',quantity:10});
    const productRepo=createProductRepository(firestore);
    const clientSales=createSalesRepository(firestore);
    const scanned=await productRepo.findByBarcode(companyId,'0036000291452');
    assert.equal(scanned.kind,'known');assert.equal(scanned.record.id,'p1');
    assert.equal((await productRepo.stockForProduct(companyId,scanned.record.id))[0].quantity,10);
    assert.equal((await shop.collection('sales').get()).size,0);
    assert.equal((await shop.collection('financeCommands').get()).size,0);
    assert.equal((await shop.collection('inventoryMovements').get()).size,0);
    assert.equal(await clientSales.financeMode(companyId),'legacy');
    await assert.rejects(mkSale(id),/لم تُفعَّل/);
    await shop.collection('financeControl').doc('config').set({mode:'server-v2',activatedAt:new Date()});
    assert.equal(await clientSales.financeMode(companyId),'server-v2');
    // Separate receipt: the scanner resolves product only, then an explicit
    // stock command is idempotent and creates a single movement.
    await shop.collection('products').doc('p2').set({name:'Stock item',unit:'piece',sku:'101',status:'active',salePrice:20,purchasePrice:10,barcode:'receipt-42',barcodeKey:'raw_726563656970742D3432'});
    await shop.collection('barcodeIndex').doc('raw_726563656970742D3432').set({status:'claimed',productId:'p2'});
    const receiptScan=await productRepo.findByBarcode(companyId,'receipt-42');
    assert.equal(receiptScan.kind,'known');
    assert.equal((await productRepo.stockForProduct(companyId,receiptScan.record.id)).length,0);
    const stockCommand={kind:'stock',warehouseId:'wh',productId:receiptScan.record.id,quantity:3};
    const stocked=await command('id-stock-000001-test',stockCommand);
    assert.equal(stocked.quantity,3);
    assert.deepEqual(await command('id-stock-000001-test',stockCommand),stocked);
    assert.equal((await read('warehouseStock','wh_p2')).quantity,3);
    assert.equal((await shop.collection('inventoryMovements').where('productId','==','p2').get()).size,1);
    const salePayload={companyId,requestId:id,kind:'sale',warehouseId:'wh',items:[{productId:scanned.record.id,quantity:2}],customerId:'cust',discount:0,paidAmount:40,paymentMethod:'transfer',invoiceDate:'2026-12-26'};
    const scope=safeFinanceScope(projectId,companyId,owner);
    const reservation=reserveRequest(scope,null,salePayload,Date.now());
    const sale=await executeFinancialCommand(db,owner,reservation.pending.command);
    // Simulate process restart after commit and before acknowledgement:
    // candidate ID changes, stored command is still exact and survives JSON.
    const reloaded=reserveRequest(scope,JSON.parse(JSON.stringify(reservation.pending)),{...salePayload,requestId:'new-candidate-000001'},Date.now());
    assert.equal(reloaded.pending.command.requestId,id);
    assert.deepEqual(await executeFinancialCommand(db,owner,reloaded.pending.command),sale);
    assert.throws(()=>reserveRequest(scope,reloaded.pending,{...salePayload,paidAmount:41},Date.now()),/طلب مالي سابق/);
    assert.deepEqual(sale,{saleId:id,invoiceNumber:'INV-1000',total:100,paidAmount:40,remainingAmount:60});
    assert.equal((await read('warehouseStock','wh_p1')).quantity,8);
    assert.equal((await read('sales',id)).tenderTransferAmount,40);
    assert.equal((await read('sales',id)).initialPaidAmount,40);
    assert.deepEqual(await mkSale(id),sale);
    assert.equal((await shop.collection('payments').get()).size,1);
    await assert.rejects(mkSale(id,{paidAmount:41}),/رقم الطلب/);
    await assert.rejects(mkSale('id-sale-000000002-test'),/الحد الائتماني/);
    await assert.rejects(command('id-collect-00001-test',{kind:'collect',saleId:id,amount:61,method:'cash'}),/أكبر/);
    await assert.rejects(command('id-collect-00002-test',{kind:'collect',saleId:id,amount:10,method:'cash'},'intruder'),/صلاحية/);
    const collection=await command('id-collect-00003-test',{kind:'collect',saleId:id,amount:20,method:'cash'});
    assert.equal(collection.paidAmount,60);assert.equal(collection.remainingAmount,40);
    assert.deepEqual(await command('id-collect-00003-test',{kind:'collect',saleId:id,amount:20,method:'cash'}),collection);
    assert.equal((await shop.collection('payments').get()).size,2);
    await assert.rejects(command('id-return-000001-test',{kind:'return',saleId:id,reason:'Test'},'seller'),/صلاحية/);
    const returned=await command('id-return-000001-test',{kind:'return',saleId:id,reason:'Test return'});
    assert.equal(returned.refundDue,60);assert.equal(returned.receivableCancelled,40);assert.equal(returned.refundStatus,'pending');
    assert.equal((await read('warehouseStock','wh_p1')).quantity,10);
    assert.equal((await shop.collection('refunds').get()).size,0);
    assert.deepEqual(await command('id-return-000001-test',{kind:'return',saleId:id,reason:'Test return'}),returned);
    assert.equal((await read('warehouseStock','wh_p1')).quantity,10);
    await assert.rejects(command('id-return-000002-test',{kind:'return',saleId:id,reason:'duplicate'}),/غير متاحة/);
    const r1=await command('id-refund-000001-test',{kind:'refund',saleId:id,amount:40,method:'transfer',reason:'Actually refunded'});
    assert.equal(r1.refundStatus,'partial');assert.equal(r1.refundedAmount,40);
    await assert.rejects(command('id-refund-000002-test',{kind:'refund',saleId:id,amount:21,method:'cash',reason:'Test'}),/أكبر/);
    const r2=await command('id-refund-000003-test',{kind:'refund',saleId:id,amount:20,method:'cash',reason:'Actually refunded'});
    assert.equal(r2.refundStatus,'completed');
    assert.equal((await read('sales',id)).initialPaidAmount,40);
    assert.equal((await read('sales',id)).total,100);
    assert.equal((await read('sales',id)).creditNote.refundedAmount,60);
    assert.equal((await read('creditNotes',id)).refundDue,60);
    assert.equal((await shop.collection('refunds').get()).size,2);
    // Verify the live client decoder and printable refund/credit note use
    // the immutable server schema, not unrelated/reconstructed values.
    const document=await clientSales.confirmedFinanceSale(companyId,id);
    assert.equal(document.creditNote.refundedAmount,60);
    assert.equal(document.initialPaidAmount,40);
    assert.equal(document.sellerIdentity.name,'Test Shop');
    const creditHtml=renderInvoiceHtml(document,'80',undefined,'credit');
    assert.match(creditHtml,/إشعار دائن/);
    assert.match(creditHtml,/Test Shop/);
    assert.match(creditHtml,/60/);
    assert.equal((await productRepo.stockForProduct(companyId,scanned.record.id))[0].quantity,10);
    // Opening recurring expenses never posts anything. A reviewed plan
    // creates only due deterministic documents and retry creates zero.
    const expenseStart=new Date();expenseStart.setUTCDate(expenseStart.getUTCDate()-3);
    await shop.collection('expenses').doc('rent-test').set({title:'Synthetic rent',amount:100,category:'rent',note:'',recurrence:'daily',startDate:expenseStart,createdAt:expenseStart});
    const plan=await clientSales.previewRecurringExpense(companyId,'rent-test');
    assert.equal(plan.pending.length,3);
    assert.equal((await shop.collection('expenses').get()).size,1);
    assert.equal(await clientSales.confirmRecurringExpense(companyId,owner,plan),3);
    assert.equal(await clientSales.confirmRecurringExpense(companyId,owner,plan),0);
    assert.equal((await shop.collection('expenses').get()).size,4);
    // Concurrent credit creates cannot both pass the same ceiling.
    const competing=await Promise.allSettled([mkSale('id-sale-000000003-test'),mkSale('id-sale-000000004-test')]);
    assert.equal(competing.filter(x=>x.status==='fulfilled').length,1);
    assert.equal(competing.filter(x=>x.status==='rejected').length,1);
    // Authenticated client (not admin SDK): all finance records remain readable
    // under normal tenant permissions but direct financial mutations fail.
    const doc=(...s)=>fs.doc(firestore,'companies',companyId,...s);
    assert.equal((await fs.getDocFromServer(doc('financeControl','config'))).data().mode,'server-v2');
    assert.equal((await fs.getDocFromServer(doc('creditNotes',id))).data().total,100);
    for(const [path,payload] of [
      [['sales',id],{status:'posted',updatedAt:fs.serverTimestamp()}],
      [['warehouseStock','wh_p1'],{warehouseId:'wh',productId:'p1',quantity:999,updatedAt:fs.serverTimestamp()}],
      [['payments','forged'],{saleId:id,amount:1,method:'cash',direction:'customer',createdBy:owner,createdAt:fs.serverTimestamp()}],
      [['creditNotes','forged'],{saleId:id,total:100}],
      [['refunds','forged'],{saleId:id,amount:1}],
      [['financeControl','config'],{mode:'legacy'}],
      [['financeCommands','fake'],{uid:owner}],
      [['inventoryMovements','fake'],{productId:'p1',warehouseId:'wh',type:'adjustment',quantity:1,createdBy:owner,createdAt:fs.serverTimestamp(),referenceType:'adjustment'}]
    ]) await assert.rejects(fs.setDoc(doc(...path),payload,{merge:true}),{code:'permission-denied'});
    await legacy.set({name:'Legacy',status:'active'});
    await legacy.collection('members').doc(owner).set({role:'owner',status:'active'});
    // Legacy direct mutations continue before activation, no cutover or history migration.
    await legacy.collection('warehouseStock').doc('wh_p1').set({warehouseId:'wh',productId:'p1',quantity:1});
    await legacy.collection('products').doc('p1').set({name:'Legacy',status:'active',unit:'piece',sku:'100',salePrice:50,purchasePrice:20});
    await legacy.collection('warehouses').doc('wh').set({name:'Legacy',status:'active'});
    const legacyStock=fs.doc(firestore,'companies','legacy_finance','warehouseStock','wh_p1');
    await fs.setDoc(legacyStock,{warehouseId:'wh',productId:'p1',quantity:2,updatedAt:fs.serverTimestamp()});
    assert.equal((await fs.getDocFromServer(legacyStock)).data().quantity,2);
    // Startup/navigation and an unspecified retry are read-only. An explicit
    // administrator review posts a single legacy pending invoice, not the
    // other invoices or old payments in its queue.
    for(const pendingId of ['legacy-pending-0001','legacy-pending-0002']){
      await legacy.collection('pendingSales').doc(pendingId).set({status:'pending',tempNumber:pendingId,warehouseId:'wh',
        items:[{productId:'p1',quantity:1}],discount:0,paidAmount:50,paymentMethod:'cash',clientCreatedAt:Date.now(),invoiceDateMs:Date.parse('2026-12-26T12:00:00Z')});
    }
    await legacy.collection('pendingPayments').doc('legacy-pay-0001').set({status:'pending',saleId:'legacy-pending-0002',amount:10,clientCreatedAt:Date.now()});
    await clientSales.loadPending('legacy_finance');
    await assert.rejects(clientSales.processPending('legacy_finance',owner),/اختر معاملة/);
    assert.equal((await fs.getDocFromServer(legacyStock)).data().quantity,2);
    assert.equal((await legacy.collection('sales').get()).size,0);
    await clientSales.processPending('legacy_finance',owner,{saleId:'legacy-pending-0001'});
    assert.equal((await fs.getDocFromServer(legacyStock)).data().quantity,1);
    assert.equal((await legacy.collection('pendingSales').doc('legacy-pending-0001').get()).data().status,'posted');
    assert.equal((await legacy.collection('pendingSales').doc('legacy-pending-0002').get()).data().status,'pending');
    assert.equal((await legacy.collection('pendingPayments').doc('legacy-pay-0001').get()).data().status,'pending');
    await legacy.collection('financeControl').doc('config').set({mode:'server-v2',activatedAt:new Date()});
    await assert.rejects(clientSales.processPending('legacy_finance',owner,{saleId:'legacy-pending-0002'}),/قديماً/);
    assert.equal((await fs.getDocFromServer(legacyStock)).data().quantity,1);
  } finally {await fs.terminate(firestore);await firebase.deleteApp(client);await deleteApp(admin);}
});
