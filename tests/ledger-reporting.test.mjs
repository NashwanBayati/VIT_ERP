import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  appendLedgerPage, assertLedgerCursor, decodeMovement, decodeTender, filterMovements, filterTenders, ledgerCoverage,
  ledgerDateBounds, ledgerDateKey, ledgerDefaultRange, ledgerPermission, ledgerScope, ledgerSignedQuantity,
  observedLedgerDate, sortLoadedLedger, sourcesFor, summarizeTender, validateLedgerRange,
} from '../src/reports/ledgerModel.ts';

const date=new Date('2026-12-25T21:00:00Z');
const movementData={type:'sale',productId:'prod1',warehouseId:'wh1',quantity:-2,referenceId:'sale1',referenceType:'sale',note:'فاتورة INV-1001',createdBy:'worker1',createdAt:date};
const paidData={financeVersion:2,direction:'customer',origin:'collection',saleId:'sale1',invoiceNumber:'INV-1001',amount:15000,method:'cash',createdAt:date,createdBy:'worker1',requestId:'request-1234567890'};
const refundData={...paidData,direction:'refund',creditNoteId:'credit1',creditNumber:'CRN-1001',amount:4000,method:'transfer'};
const identity={companyId:'company-a',userId:'user-a',kind:'movement',range:{mode:'period',from:'2026-12-01',to:'2026-12-26'}};

test('Baghdad civil date bounds include midnight and exclude exactly next day; impossible and reversed date ranges rejected',()=>{
 assert.equal(ledgerDateKey(date),'2026-12-26');assert.equal(ledgerDateKey(new Date(date.getTime()-1)),'2026-12-25');
 assert.deepEqual(ledgerDefaultRange(date),{mode:'period',from:'2026-12-01',to:'2026-12-26'});
 const bounds=ledgerDateBounds(identity.range);assert.equal(bounds.start.toISOString(),'2026-11-30T21:00:00.000Z');assert.equal(bounds.end.toISOString(),'2026-12-26T21:00:00.000Z');
 assert.throws(()=>validateLedgerRange({mode:'period',from:'2026-02-31',to:'2026-03-01'}));assert.throws(()=>validateLedgerRange({mode:'period',from:'2026-12-27',to:'2026-12-26'}));
 assert.equal(observedLedgerDate({toDate(){throw new Error('malformed')}}),null);
});
test('permissions use active company membership, owner/admin, inventory and dashboard; explicit false does not grant by role',()=>{
 for(const role of ['owner','admin'])for(const kind of ['movement','tender'])assert.equal(ledgerPermission(kind,{status:'active',role,permissions:{}}),true);
 assert.equal(ledgerPermission('movement',{status:'active',role:'warehouse',permissions:{inventory:true}}),true);
 assert.equal(ledgerPermission('tender',{status:'active',role:'warehouse',permissions:{inventory:true}}),false);
 assert.equal(ledgerPermission('movement',{status:'active',role:'accounting',permissions:{dashboard:true}}),false);
 assert.equal(ledgerPermission('tender',{status:'active',role:'accounting',permissions:{dashboard:true}}),true);
 assert.equal(ledgerPermission('tender',{status:'active',role:'sales',permissions:{sales:true,dashboard:false}}),false);
 assert.equal(ledgerPermission('movement',{status:'inactive',role:'owner'}),false);assert.equal(ledgerPermission('movement',{status:'active',role:'unknown',permissions:{inventory:true}}),false);
 assert.equal(ledgerPermission('movement',{status:'active',role:'warehouse'}),true);assert.equal(ledgerPermission('tender',{status:'active',role:'accounting'}),true);
 assert.equal(ledgerPermission('tender',{status:'active',role:'accounting',permissions:null}),false);
});
test('paging cursor must stay in the same scope/source/range, and dated cursors retain timestamp precision',()=>{
 const rawTimestamp={seconds:1,nanoseconds:1,toDate:()=>date};const cursor={scope:ledgerScope(identity),source:'inventoryMovements',lastId:'doc1',lastCreatedAt:rawTimestamp};
 assert.doesNotThrow(()=>assertLedgerCursor(identity,'inventoryMovements',cursor));assert.equal(cursor.lastCreatedAt,rawTimestamp);
 for(const shifted of [{...identity,companyId:'other'},{...identity,userId:'other'},{...identity,range:{mode:'all'}}]) assert.throws(()=>assertLedgerCursor(shifted,'inventoryMovements',cursor));
 assert.throws(()=>assertLedgerCursor(identity,'payments',cursor));assert.throws(()=>assertLedgerCursor(identity,'inventoryMovements',{...cursor,lastCreatedAt:undefined}));
 assert.deepEqual(sourcesFor('tender'),['payments','refunds']);
});
test('movement signed quantity remains exactly stored; never reconstruct historical balance or guess sign/old date',()=>{
 const row=decodeMovement('m1',movementData);assert.equal(row.quantity,-2);assert.equal(ledgerSignedQuantity(row.quantity),'-2');assert.equal(row.beforeQuantity,null);assert.equal(row.afterQuantity,null);assert.equal(row.incomplete,false);
 assert.equal(row.referenceId,'sale1');assert.equal(row.note,'فاتورة INV-1001');
 const bad=decodeMovement('m2',{...movementData,quantity:2,beforeQuantity:10,afterQuantity:7,createdAt:undefined});assert.equal(bad.quantity,2);assert.equal(bad.date,null);assert.equal(bad.beforeQuantity,null);assert.equal(bad.afterQuantity,null);assert.equal(bad.incomplete,true);
 assert.equal(decodeMovement('m3',{...movementData,quantity:'2'}).quantity,null);
 const explicit=decodeMovement('m4',{...movementData,beforeQuantity:10,afterQuantity:8});assert.equal(explicit.beforeQuantity,10);assert.equal(explicit.afterQuantity,8);
});
test('only actual fully linked v2 payment/refund records enter cash or transfer documented totals, not sale status or credit amount',()=>{
 const paid=decodeTender('payments','same-id',paidData);const refunded=decodeTender('refunds','same-id',refundData);
 assert.equal(paid.verification,'documented');assert.equal(refunded.verification,'documented');assert.notEqual(paid.id,refunded.id);
 const creditWithoutRefund=decodeTender('refunds','credit-only',{financeVersion:2,creditNumber:'CRN-1001',refundDue:15000,status:'returned',createdAt:date});
 const malformed=decodeTender('refunds','bad',{...refundData,creditNoteId:''});assert.equal(creditWithoutRefund.verification,'unverified');assert.equal(malformed.verification,'unverified');assert.equal(creditWithoutRefund.amount,null);
 const totals=summarizeTender([paid,refunded,creditWithoutRefund,malformed]);assert.equal(totals.cashReceived,15000);assert.equal(totals.transferRefunded,4000);assert.equal(totals.cashRefunded,0);assert.equal(totals.unverifiedCount,2);
});
test('historical receipts are recorded but tender unknown even if method field says cash; invalid/future schema not classified as known',()=>{
 const old=decodeTender('payments','old',{...paidData,financeVersion:undefined,method:'cash'});assert.equal(old.verification,'legacy');assert.equal(old.method,'unknown');
 const future=decodeTender('payments','future',{...paidData,financeVersion:3});assert.equal(future.verification,'unverified');
 const malformed=decodeTender('payments','wrong',{...paidData,origin:'unknown',direction:'supplier',amount:999999});assert.equal(malformed.verification,'unverified');
 const totals=summarizeTender([old,future,malformed]);assert.equal(totals.legacyReceived,15000);assert.equal(totals.cashReceived,0);assert.equal(totals.transferReceived,0);assert.equal(totals.unverifiedCount,2);
});
test('summary refuses unsafe-number overflow or duplicate events; separate source identities prevent accidental collisions',()=>{
 const a=decodeTender('payments','one',{...paidData,amount:Number.MAX_SAFE_INTEGER});const b=decodeTender('payments','two',paidData);
 assert.equal(summarizeTender([a,b]).overflow,true);assert.equal(summarizeTender([b,b]).overflow,true);
 assert.equal(summarizeTender([decodeTender('payments','one',paidData),decodeTender('refunds','one',refundData)]).overflow,false);
});
test('loaded paging rejects duplicates, filters only loaded records, and sorts missing dates after known',()=>{
 const first={...decodeMovement('one',movementData),productLabel:'إضاءة',productSku:'100',warehouseLabel:'المخزن الأول'};
 const second={...decodeMovement('two',{...movementData,createdAt:undefined,type:'adjustment',quantity:1}),productLabel:'كابل',warehouseLabel:'الثاني'};
 assert.equal(appendLedgerPage([first],[second]).length,2);assert.throws(()=>appendLedgerPage([first],[first]));
 assert.deepEqual(sortLoadedLedger([second,first]).map(r=>r.id),[first.id,second.id]);
 assert.deepEqual(filterMovements([first,second],{query:'اضاءة',warehouse:'المخزن',type:'sale'}).map(r=>r.id),[first.id]);
 assert.equal(filterMovements([first],{query:'not available',warehouse:'',type:'all'}).length,0);
 const receipt=decodeTender('payments','one',paidData),refund=decodeTender('refunds','two',refundData);
 assert.deepEqual(filterTenders([receipt,refund],{query:'CRN-1001',method:'transfer',direction:'refund'}),[refund]);
});
test('coverage warns legacy, cutover day, and never claims complete bank or cash balance',()=>{
 const activated={financeMode:'server-v2',activatedAt:date};assert.match(ledgerCoverage(identity.range,activated),/قبل التفعيل/);assert.match(ledgerCoverage({mode:'all'},activated),/قبل التفعيل/);
 assert.match(ledgerCoverage({mode:'period',from:'2026-12-27',to:'2026-12-27'},activated),/ليس كشف حساب أو رصيداً/);assert.match(ledgerCoverage(identity.range,{financeMode:'legacy',activatedAt:null}),/غير مفعّل/);
});
test('new repositories remain read-only and use fresh metadata, server range, and explicit cursor scopes',()=>{
 const src=readFileSync(new URL('../src/reports/ledgerRepository.ts',import.meta.url),'utf8');
 assert.doesNotMatch(src,/\b(setDoc|updateDoc|deleteDoc|addDoc|runTransaction|executeFinanceCommand)\b/);assert.match(src,/metadata\.fromCache/);assert.match(src,/metadata\.hasPendingWrites/);assert.match(src,/assertLedgerCursor/);assert.match(src,/limit\(LEDGER_PAGE_SIZE\+1\)/);assert.match(src,/warehouseStock/);
 const model=readFileSync(new URL('../src/reports/ledgerModel.ts',import.meta.url),'utf8');assert.doesNotMatch(model,/cashAmount|remainingAmount|refundDue/);
});

test('only documented stock operation movements give admins a linked document route',async()=>{
 const {decodeMovement,linkedStockOperationId}=await import('../src/reports/ledgerModel.ts');
 const id='stock-operation-00001',data={type:'transfer_out',productId:'p',warehouseId:'wh',quantity:-2,beforeQuantity:5,afterQuantity:3,referenceType:'transfer',referenceId:id,requestId:id,createdAt:new Date()};
 const decoded=decodeMovement('movement',data);assert.equal(linkedStockOperationId(decoded,true),id);assert.equal(linkedStockOperationId(decoded,false),null);
 for(const patch of [{requestId:undefined},{afterQuantity:4},{referenceType:'purchase'},{referenceId:'different-reference'},{createdAt:undefined}])assert.equal(linkedStockOperationId(decodeMovement('movement',{...data,...patch}),true),null);
 const count=decodeMovement('count',{...data,type:'count_adjustment',referenceType:'count',quantity:1,beforeQuantity:3,afterQuantity:4});assert.equal(linkedStockOperationId(count,true),id);
});

test('supplier payments are separately documented only when actual and linked, never counted as customer refunds',()=>{
 const supplier={companyId:'company-a',financeVersion:2,direction:'supplier',origin:'supplier_payment',supplierId:'supplier-a',supplierName:'Synthetic vendor',supplierInvoiceId:'bill-a',vendorInvoiceNumber:'V-100',invoiceNumber:'PINV-1001',amount:750,method:'cash',confirmedActual:true,createdAt:date,createdBy:'worker1',requestId:'supplier-request-0001'};
 const good=decodeTender('supplierPayments','p1',supplier,'company-a');assert.equal(decodeTender('supplierPayments','foreign',{...supplier,companyId:'other'},'company-a').verification,'unverified');assert.equal(good.verification,'documented');assert.equal(good.direction,'supplierPayment');
 const transfer=decodeTender('supplierPayments','p2',{...supplier,method:'transfer',amount:250});
 const unknown=decodeTender('supplierPayments','p3',{...supplier,confirmedActual:false});assert.equal(unknown.verification,'unverified');assert.equal(unknown.method,'unknown');
 for(const field of ['supplierId','supplierInvoiceId','vendorInvoiceNumber','invoiceNumber','requestId'])assert.equal(decodeTender('supplierPayments','bad',{...supplier,[field]:undefined}).verification,'unverified');
 const totals=summarizeTender([good,transfer,unknown,decodeTender('payments','p1',paidData),decodeTender('refunds','p1',refundData)]);assert.equal(totals.supplierCashPaid,750);assert.equal(totals.supplierTransferPaid,250);assert.equal(totals.cashReceived,15000);assert.equal(totals.transferRefunded,4000);assert.equal(totals.cashRefunded,0);assert.equal(totals.unverifiedCount,1);
 assert.deepEqual(sourcesFor('tender',true),['payments','refunds','supplierPayments','supplierRefunds','supplierPaymentCorrections']);assert.deepEqual(sourcesFor('tender'),['payments','refunds']);const scope={...identity,kind:'tender',includeSupplierPayments:true};const cursor={scope:ledgerScope(scope),source:'supplierPayments',lastId:'p1',lastCreatedAt:date};assert.doesNotThrow(()=>assertLedgerCursor(scope,'supplierPayments',cursor));assert.throws(()=>assertLedgerCursor({...scope,includeSupplierPayments:false},'supplierPayments',cursor));
});
test('purchase receipt reversals are explicitly negative and not classified as customer returns',()=>{
 const reversal=decodeMovement('r1',{...movementData,type:'purchase_receipt_reversal',referenceType:'purchase_receipt_reversal',quantity:-2,beforeQuantity:5,afterQuantity:3});assert.equal(reversal.movementType,'purchase_receipt_reversal');assert.equal(reversal.incomplete,false);assert.equal(decodeMovement('r2',{...movementData,type:'purchase_receipt_reversal',quantity:2}).incomplete,true);
});

test('purchase receipt and reversal links require trusted persisted identifiers, signed amounts and admin',async()=>{
 const {linkedProcurementDocument}=await import('../src/reports/ledgerModel.ts');const id='purchase-doc-0000001',data={...movementData,type:'purchase_receipt',referenceType:'purchase_receipt',referenceId:id,requestId:id,quantity:3,beforeQuantity:4,afterQuantity:7};
 const row=decodeMovement('receipt',data);assert.deepEqual(linkedProcurementDocument(row,true),{kind:'receipt',id});assert.equal(linkedProcurementDocument(row,false),null);assert.equal(linkedProcurementDocument(decodeMovement('legacy',{...data,requestId:undefined}),true),null);
 const reversal=decodeMovement('reversal',{...data,type:'purchase_receipt_reversal',referenceType:'purchase_receipt_reversal',quantity:-3,beforeQuantity:7,afterQuantity:4});assert.deepEqual(linkedProcurementDocument(reversal,true),{kind:'reversal',id});
});

test('supplier correction and refund never become customer refund or inferred cash; exact correction excludes original even outside report range',async()=>{
 const {projectSupplierPayment,projectSupplierPaymentCorrection,linkedSupplierCorrection,linkedSupplierPaymentId}=await import('../src/reports/ledgerModel.ts');
 const id='supplier-payment-0001',payment={companyId:'company-a',financeVersion:2,direction:'supplier',origin:'supplier_payment',supplierId:'sup',supplierName:'Synthetic supplier',supplierInvoiceId:'bill',vendorInvoiceNumber:'VN',invoiceNumber:'PINV-1',amount:750,method:'cash',confirmedActual:true,createdAt:date,createdBy:'worker1',requestId:'request-original-001'};
 const common={companyId:'company-a',financeVersion:2,supplierId:'sup',supplierName:'Synthetic supplier',invoiceId:'bill',vendorInvoiceNumber:'VN',invoiceNumber:'PINV-1',createdBy:'worker1',reason:'Synthetic',createdAt:new Date('2027-01-03T00:00:00Z'),requestId:'request-correction-1'};
 const correction={...common,direction:'supplier_payment_correction',origin:'supplier_payment_correction',paymentId:id,amount:750,method:'cash',correctionDate:'2027-01-03',originalPostedAt:date,confirmedErroneousRecord:true,actualMoneyReceived:false};
 const refund={...common,direction:'supplier_refund',origin:'supplier_refund',amount:200,method:'transfer',actualDate:'2027-01-03',confirmedActual:true};
 const actual=projectSupplierPayment(id,payment,null,'company-a'),corrected=projectSupplierPayment(id,payment,correction,'company-a'),event=projectSupplierPaymentCorrection(id,correction,payment,'company-a'),money=decodeTender('supplierRefunds','supplier-refund-0001',refund,'company-a');
 assert.equal(actual.verification,'documented');assert.equal(corrected.verification,'corrected');assert.equal(event.verification,'noncashCorrection');assert.equal(money.verification,'documented');assert.equal(money.direction,'supplierRefund');
 assert.equal(linkedSupplierPaymentId(corrected,true),id);assert.deepEqual(linkedSupplierCorrection(event,true),{kind:'paymentCorrection',id});assert.deepEqual(linkedSupplierCorrection(money,true),{kind:'refund',id:'supplier-refund-0001'});assert.equal(linkedSupplierCorrection(money,false),null);
 let result=summarizeTender([corrected]);assert.equal(result.supplierCashPaid,0);assert.equal(result.correctedPaymentCount,1);assert.equal(result.noncashCorrectionCount,0);assert.equal(result.supplierCashRefunded,0);
 result=summarizeTender([corrected,event,money,decodeTender('payments','customer1',paidData),decodeTender('refunds','customer2',refundData)]);assert.equal(result.supplierCashPaid,0);assert.equal(result.supplierTransferRefunded,200);assert.equal(result.transferRefunded,4000);assert.equal(result.cashReceived,15000);assert.equal(result.correctedPaymentCount,1);assert.equal(result.noncashCorrectionCount,1);assert.equal(result.documentedCount,3);
 for(const patch of [{actualMoneyReceived:true},{confirmedErroneousRecord:false},{amount:751},{method:'transfer'},{invoiceId:'other'},{companyId:'other'},{originalPostedAt:new Date('2026-01-01')}]){
  const disputed=projectSupplierPayment(id,payment,{...correction,...patch},'company-a');assert.equal(disputed.verification,'unverified');assert.equal(summarizeTender([disputed]).supplierCashPaid,0);assert.equal(projectSupplierPaymentCorrection(id,{...correction,...patch},payment,'company-a').verification,'unverified');
 }
 assert.equal(projectSupplierPaymentCorrection(id,correction,null,'company-a').verification,'unverified');assert.equal(decodeTender('supplierRefunds','invalid',{...refund,confirmedActual:false},'company-a').verification,'unverified');
 const data={...movementData,type:'supplier_return',referenceType:'supplier_return',referenceId:'supplier-credit-001',requestId:'supplier-credit-001',quantity:-2,beforeQuantity:4,afterQuantity:2};const {linkedProcurementDocument}=await import('../src/reports/ledgerModel.ts');assert.deepEqual(linkedProcurementDocument(decodeMovement('return',data),true),{kind:'credit',id:'supplier-credit-001'});assert.equal(decodeMovement('return',{...data,quantity:2}).incomplete,true);
});
