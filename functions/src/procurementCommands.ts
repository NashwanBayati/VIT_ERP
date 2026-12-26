import { createHash } from 'node:crypto';
import { FieldValue, type Firestore, type Transaction, type DocumentReference, type DocumentData } from 'firebase-admin/firestore';
import { HttpsError } from 'firebase-functions/v2/https';
import { amount, conflict, docId, plus, record, text } from './financePolicy';
import { canExecuteProcurement, lineAmounts, parseProcurementCommand, summarizeLines, type ProcurementCommand, type OrderInputLine } from './procurementPolicy';

type Obj=Record<string,unknown>;
const now=()=>FieldValue.serverTimestamp();
const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const stockKey=(warehouse:string,product:string)=>`${warehouse}_${product}`;
const validStatuses=['draft','approved','partially_received','received','closed','cancelled'];
const nameOf=(data:Obj,label:string)=>text(data.name,label,120,true);
const active=(data:Obj|undefined,label:string)=>{if(!data||data.status!=='active')return conflict(`${label} غير متاح.`);return data;};
function isStockProduct(data:Obj){if(data.itemType==='service'||(typeof data.unit==='string'&&data.unit.trim()==='خدمة')||(data.itemType!==undefined&&data.itemType!=='product'))return conflict('هذا الإصدار يستقبل أصناف المخزون فقط، وليس الخدمات.');return data;}
function quantityOf(data:Obj|undefined,warehouseId:string,productId:string){
  if(!data)return 0;
  if(data.warehouseId!==warehouseId||data.productId!==productId||typeof data.quantity!=='number'||!Number.isSafeInteger(data.quantity))return conflict('بيانات رصيد المخزون متضاربة.');
  return data.quantity;
}
function checkRevision(stored:unknown,expected:number){if(amount(stored,'إصدار السجل',true)!==expected)return conflict('تغير السجل منذ تحميله. حدّث السجل وراجع الكميات قبل طلب جديد.');}
function requireDoc(data:Obj|undefined,label:string):Obj{if(!data)return conflict(`${label} غير موجود.`);return data;}
function orderLines(data:Obj){
  if(!Array.isArray(data.items)||!data.items.length||data.items.length>25)return conflict('أسطر أمر الشراء غير مكتملة.');
  const rows=data.items.map(raw=>{const line=record(raw,'سطر الأمر');const quantity=amount(line.quantity,'الكمية المطلوبة',true),receivedQty=amount(line.receivedQty,'الكمية المستلمة');if(receivedQty>quantity)return conflict('كمية الاستلام تتجاوز الأمر.');
    return {lineId:docId(line.lineId,'سطر الأمر'),productId:docId(line.productId,'الصنف'),productName:text(line.productName,'اسم الصنف',120,true),sku:text(line.sku,'رمز الصنف',60),unit:text(line.unit,'الوحدة',40,true),quantity,receivedQty,unitPrice:amount(line.unitPrice,'السعر المتوقع'),discount:amount(line.discount,'الخصم'),gross:amount(line.gross,'المجموع'),total:amount(line.total,'الصافي')};});
  if(new Set(rows.map(x=>x.lineId)).size!==rows.length||new Set(rows.map(x=>x.productId)).size!==rows.length)return conflict('تكرار أسطر الأمر.');
  for(const row of rows){const a=lineAmounts(row.quantity,row.unitPrice,row.discount);if(a.gross!==row.gross||a.total!==row.total)return conflict('إجماليات الأمر غير متطابقة.');}
  return rows;
}
function receiptLines(data:Obj){
  if(!Array.isArray(data.items)||!data.items.length||data.items.length>25)return conflict('بيانات الاستلام غير مكتملة.');
  const rows=data.items.map(raw=>{const line=record(raw,'سطر الاستلام');return {lineId:docId(line.lineId,'سطر الاستلام'),productId:docId(line.productId,'الصنف'),productName:text(line.productName,'اسم الصنف',120,true),sku:text(line.sku,'الرمز',60),unit:text(line.unit,'الوحدة',40,true),quantity:amount(line.quantity,'كمية الاستلام',true),expectedUnitPrice:amount(line.expectedUnitPrice,'السعر المتوقع')};});
  if(new Set(rows.map(x=>x.lineId)).size!==rows.length||new Set(rows.map(x=>x.productId)).size!==rows.length)return conflict('تكرار أسطر الاستلام.');return rows;
}
function billedLines(state:Obj,rows:ReturnType<typeof receiptLines>){
  if(!Array.isArray(state.billedLines)||state.billedLines.length!==rows.length)return conflict('بيانات الكميات المفوترة غير مكتملة.');
  const out=state.billedLines.map(raw=>{const l=record(raw,'سطر مفوتر');const lineId=docId(l.lineId,'السطر'),billedQty=amount(l.billedQty,'الكمية المفوترة');const row=rows.find(x=>x.lineId===lineId);if(!row||billedQty>row.quantity)return conflict('كمية مفوترة متضاربة.');return {lineId,billedQty};});
  if(new Set(out.map(x=>x.lineId)).size!==out.length)return conflict('تكرار سطر مفوتر.');return out;
}
function orderStatus(rows:ReturnType<typeof orderLines>){return rows.every(x=>x.receivedQty===x.quantity)?'received':rows.some(x=>x.receivedQty>0)?'partially_received':'approved';}
function stockRef(company:DocumentReference,warehouseId:string,productId:string){return company.collection('warehouseStock').doc(stockKey(warehouseId,productId));}
async function sequence(tx:Transaction,company:DocumentReference,kind:string,prefix:string){
  const ref=company.collection('sequences').doc(kind),snap=await tx.get(ref);
  const last=snap.exists?amount(snap.data()?.lastNumber,'التسلسل'):999;if(last<999)return conflict('تسلسل المشتريات غير صالح.');
  const next=plus(last,1);return {ref,next,number:prefix+'-'+next};
}
async function masterSnapshot(tx:Transaction,company:DocumentReference,input:{supplierId:string;warehouseId:string;items:OrderInputLine[]}){
  const [supplier,warehouse,productDocs]=await Promise.all([
    tx.get(company.collection('suppliers').doc(input.supplierId)),tx.get(company.collection('warehouses').doc(input.warehouseId)),
    Promise.all(input.items.map(item=>tx.get(company.collection('products').doc(item.productId)))),
  ]);
  const supplierName=nameOf(active(supplier.data(),'المورد'),'اسم المورد'),warehouseName=nameOf(active(warehouse.data(),'المخزن'),'اسم المخزن');
  const items=input.items.map((row,i)=>{const data=isStockProduct(active(productDocs[i].data(),'الصنف'));return {lineId:`line-${String(i+1).padStart(3,'0')}`,productId:row.productId,productName:nameOf(data,'اسم الصنف'),sku:text(data.sku,'الرمز',60),unit:text(data.unit,'الوحدة',40,true),quantity:row.quantity,receivedQty:0,unitPrice:row.unitPrice,...lineAmounts(row.quantity,row.unitPrice,row.discount)};});
  return {supplierName,warehouseName,items,...summarizeLines(items)};
}
async function createOrder(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'purchaseOrderCreate'}>){
  const ref=company.collection('purchaseOrders').doc(c.requestId);
  const [seq,masters,existing]=await Promise.all([sequence(tx,company,'purchaseOrders','PO'),masterSnapshot(tx,company,c),tx.get(ref)]);
  if(existing.exists)return conflict('رقم الأمر مستخدم.');
  tx.create(ref,{companyId:c.companyId,financeVersion:2,orderNumber:seq.number,supplierId:c.supplierId,warehouseId:c.warehouseId,orderDate:c.orderDate,note:c.note,...masters,status:'draft',revision:1,createdBy:uid,createdAt:now(),updatedAt:now(),requestId:c.requestId});
  tx.set(seq.ref,{lastNumber:seq.next});return {orderId:ref.id,orderNumber:seq.number,status:'draft',revision:1,total:masters.total};
}
async function changeOrder(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'purchaseOrderUpdate'|'purchaseOrderApprove'|'purchaseOrderCancel'|'purchaseOrderClose'}>){
  const ref=company.collection('purchaseOrders').doc(c.orderId),data=requireDoc((await tx.get(ref)).data(),'أمر الشراء');
  if(data.companyId!==c.companyId||!validStatuses.includes(String(data.status)))return conflict('أمر الشراء غير صالح.');
  checkRevision(data.revision,c.expectedRevision);const rows=orderLines(data),orderNumber=text(data.orderNumber,'رقم الأمر',60,true),revision=plus(c.expectedRevision,1);
  if(c.kind==='purchaseOrderUpdate'){
    if(data.status!=='draft'||rows.some(x=>x.receivedQty!==0))return conflict('لا يمكن تعديل أمر معتمد أو مستلم.');
    const masters=await masterSnapshot(tx,company,c);
    tx.update(ref,{supplierId:c.supplierId,warehouseId:c.warehouseId,orderDate:c.orderDate,note:c.note,...masters,revision,updatedAt:now(),updatedBy:uid});
    return {orderId:ref.id,orderNumber,status:'draft',revision,total:masters.total};
  }
  if(c.kind==='purchaseOrderApprove'){
    if(data.status!=='draft'||rows.some(x=>x.receivedQty!==0))return conflict('الأمر ليس مسودة قابلة للاعتماد.');
    // Revalidate active master records before approving, but leave the stored
    // draft snapshot and prices untouched.
    const [supplier,warehouse,products]=await Promise.all([tx.get(company.collection('suppliers').doc(docId(data.supplierId,'المورد'))),tx.get(company.collection('warehouses').doc(docId(data.warehouseId,'المخزن'))),Promise.all(rows.map(row=>tx.get(company.collection('products').doc(row.productId))))]);
    active(supplier.data(),'المورد');active(warehouse.data(),'المخزن');for(const product of products)isStockProduct(active(product.data(),'الصنف'));
    tx.update(ref,{status:'approved',approvedAt:now(),approvedBy:uid,revision,updatedAt:now()});return {orderId:ref.id,orderNumber,status:'approved',revision};
  }
  if(c.kind==='purchaseOrderCancel'){
    if(!['draft','approved'].includes(String(data.status))||rows.some(x=>x.receivedQty!==0))return conflict('لا يمكن إلغاء أمر استُلمت منه بضاعة. أغلق المتبقي أو استخدم عكس الاستلام غير المفوتر.');
    tx.update(ref,{status:'cancelled',cancelledAt:now(),cancelledBy:uid,cancelReason:c.reason,revision,updatedAt:now()});return {orderId:ref.id,orderNumber,status:'cancelled',revision};
  }
  if(data.status!=='partially_received'||!rows.some(x=>x.receivedQty>0&&x.receivedQty<=x.quantity)||!rows.some(x=>x.receivedQty<x.quantity))return conflict('يمكن إغلاق المتبقي فقط في أمر مستلم جزئياً.');
  tx.update(ref,{status:'closed',closedAt:now(),closedBy:uid,closeReason:c.reason,revision,updatedAt:now()});return {orderId:ref.id,orderNumber,status:'closed',revision};
}
async function receiveGoods(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'purchaseReceipt'}>){
  const orderRef=company.collection('purchaseOrders').doc(c.orderId),receiptRef=company.collection('goodsReceipts').doc(c.requestId),stateRef=company.collection('goodsReceiptStates').doc(receiptRef.id);
  const [orderDoc,seq,old,stateOld]=await Promise.all([tx.get(orderRef),sequence(tx,company,'goodsReceipts','GR'),tx.get(receiptRef),tx.get(stateRef)]);
  if(old.exists||stateOld.exists)return conflict('رقم الاستلام مستخدم.');
  const order=requireDoc(orderDoc.data(),'أمر الشراء');if(order.companyId!==c.companyId||!['approved','partially_received'].includes(String(order.status)))return conflict('أمر الشراء غير قابل للاستلام.');
  checkRevision(order.revision,c.expectedRevision);if(c.receiptDate<text(order.orderDate,'تاريخ الأمر',10,true))return conflict('تاريخ الاستلام قبل أمر الشراء.');
  const rows=orderLines(order),warehouseId=docId(order.warehouseId,'المخزن'),supplierId=docId(order.supplierId,'المورد');
  const received=c.items.map(item=>{const row=rows.find(x=>x.lineId===item.lineId);if(!row||item.quantity>row.quantity-row.receivedQty)return conflict('كمية الاستلام تتجاوز المتبقي في الأمر.');return {...row,receivedNow:item.quantity};});
  const refs=received.map(row=>stockRef(company,warehouseId,row.productId));if(new Set(refs.map(x=>x.id)).size!==refs.length)return conflict('تعارض مفاتيح رصيد المخزون.');
  const [supplier,warehouse,products,stocks]=await Promise.all([tx.get(company.collection('suppliers').doc(supplierId)),tx.get(company.collection('warehouses').doc(warehouseId)),Promise.all(received.map(row=>tx.get(company.collection('products').doc(row.productId)))),Promise.all(refs.map(ref=>tx.get(ref)))]);
  const supplierName=nameOf(active(supplier.data(),'المورد'),'اسم المورد'),warehouseName=nameOf(active(warehouse.data(),'المخزن'),'اسم المخزن');for(const product of products)isStockProduct(active(product.data(),'الصنف'));
  const items=received.map(row=>({lineId:row.lineId,productId:row.productId,productName:row.productName,sku:row.sku,unit:row.unit,quantity:row.receivedNow,expectedUnitPrice:row.unitPrice}));
  const updated=rows.map(row=>({...row,receivedQty:plus(row.receivedQty,received.find(x=>x.lineId===row.lineId)?.receivedNow??0)}));const status=orderStatus(updated),revision=plus(c.expectedRevision,1),orderNumber=text(order.orderNumber,'رقم الأمر',60,true);
  tx.create(receiptRef,{companyId:c.companyId,financeVersion:2,receiptNumber:seq.number,orderId:c.orderId,orderNumber,supplierId,supplierName,warehouseId,warehouseName,receiptDate:c.receiptDate,items,note:c.note,createdBy:uid,createdAt:now(),requestId:c.requestId});
  tx.create(stateRef,{receiptId:receiptRef.id,status:'posted',billedLines:items.map(x=>({lineId:x.lineId,billedQty:0})),revision:1,updatedAt:now()});
  tx.update(orderRef,{items:updated,status,revision,updatedAt:now()});tx.set(seq.ref,{lastNumber:seq.next});
  received.forEach((row,i)=>{const before=quantityOf(stocks[i].data(),warehouseId,row.productId),after=plus(before,row.receivedNow);
    tx.set(refs[i],{warehouseId,productId:row.productId,quantity:after,updatedAt:now()});
    tx.create(company.collection('inventoryMovements').doc(hash('purchase_receipt',c.requestId,row.lineId)),{productId:row.productId,warehouseId,type:'purchase_receipt',quantity:row.receivedNow,beforeQuantity:before,afterQuantity:after,referenceId:receiptRef.id,referenceType:'purchase_receipt',note:seq.number,createdAt:now(),createdBy:uid,requestId:c.requestId});});
  return {receiptId:receiptRef.id,receiptNumber:seq.number,orderId:c.orderId,orderNumber,orderStatus:status,orderRevision:revision};
}
async function reverseReceipt(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'purchaseReceiptReverse'}>){
  const receiptRef=company.collection('goodsReceipts').doc(c.receiptId),stateRef=company.collection('goodsReceiptStates').doc(c.receiptId),reversalRef=company.collection('goodsReceiptReversals').doc(c.requestId);
  const [receiptDoc,stateDoc,reversalDoc]=await Promise.all([tx.get(receiptRef),tx.get(stateRef),tx.get(reversalRef)]);
  if(reversalDoc.exists)return conflict('رقم مستند العكس مستخدم.');
  const receipt=requireDoc(receiptDoc.data(),'الاستلام'),state=requireDoc(stateDoc.data(),'حالة الاستلام');
  if(receipt.companyId!==c.companyId||state.receiptId!==c.receiptId||state.status!=='posted')return conflict('هذا الاستلام غير متاح للعكس.');
  checkRevision(state.revision,c.expectedRevision);const items=receiptLines(receipt);if(billedLines(state,items).some(x=>x.billedQty>0))return conflict('لا يمكن عكس استلام مفوتر. يلزم إشعار دائن/مرتجع مورد موثّق؛ هذه الوظيفة غير متاحة بعد.');
  const orderId=docId(receipt.orderId,'أمر الشراء'),orderRef=company.collection('purchaseOrders').doc(orderId),warehouseId=docId(receipt.warehouseId,'المخزن');
  const refs=items.map(row=>stockRef(company,warehouseId,row.productId));if(new Set(refs.map(x=>x.id)).size!==refs.length)return conflict('مفاتيح المخزون متضاربة.');
  const [orderDoc,stocks]=await Promise.all([tx.get(orderRef),Promise.all(refs.map(ref=>tx.get(ref)))]),order=requireDoc(orderDoc.data(),'أمر الشراء');
  if(order.companyId!==c.companyId||order.supplierId!==receipt.supplierId||order.warehouseId!==warehouseId||!['partially_received','received','closed'].includes(String(order.status)))return conflict('بيانات أمر الشراء والاستلام متضاربة.');
  const rows=orderLines(order);for(const item of items){const row=rows.find(x=>x.lineId===item.lineId);if(!row||row.productId!==item.productId||row.receivedQty<item.quantity)return conflict('كمية الأمر غير مطابقة للاستلام.');}
  const balances=items.map((item,i)=>{const before=quantityOf(stocks[i].data(),warehouseId,item.productId);if(before<item.quantity)return conflict('الكمية الحالية لا تكفي لعكس الاستلام؛ لا يتم إنشاء رصيد سالب.');return {before,after:before-item.quantity};});
  const updated=rows.map(row=>({...row,receivedQty:row.receivedQty-(items.find(x=>x.lineId===row.lineId)?.quantity??0)}));const status=order.status==='closed'?'closed':orderStatus(updated),orderRevision=plus(amount(order.revision,'إصدار الأمر',true),1),receiptRevision=plus(c.expectedRevision,1),receiptNumber=text(receipt.receiptNumber,'رقم الاستلام',60,true),reversalNumber='REV-'+receiptNumber;
  tx.create(reversalRef,{companyId:c.companyId,financeVersion:2,reversalNumber,receiptId:c.receiptId,receiptNumber,orderId,supplierId:receipt.supplierId,warehouseId,items,reason:c.reason,createdBy:uid,createdAt:now(),requestId:c.requestId});
  tx.update(stateRef,{status:'reversed',reversalId:reversalRef.id,reversalNumber,reversedBy:uid,reversedAt:now(),revision:receiptRevision,updatedAt:now()});
  tx.update(orderRef,{status,items:updated,revision:orderRevision,updatedAt:now()});
  items.forEach((row,i)=>{const {before,after}=balances[i];tx.set(refs[i],{productId:row.productId,warehouseId,quantity:after,updatedAt:now()});tx.create(company.collection('inventoryMovements').doc(hash('purchase_receipt_reversal',c.requestId,row.lineId)),{productId:row.productId,warehouseId,type:'purchase_receipt_reversal',quantity:-row.quantity,beforeQuantity:before,afterQuantity:after,referenceType:'purchase_receipt_reversal',referenceId:reversalRef.id,originalReceiptId:c.receiptId,note:reversalNumber,createdAt:now(),createdBy:uid,requestId:c.requestId});});
  return {receiptId:c.receiptId,receiptNumber,reversalId:reversalRef.id,reversalNumber,orderId,orderStatus:status,orderRevision};
}
async function postBill(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'supplierInvoice'}>){
  const invoiceRef=company.collection('supplierInvoices').doc(c.requestId),stateRef=company.collection('supplierInvoiceStates').doc(invoiceRef.id),keyRef=company.collection('supplierInvoiceKeys').doc(hash(c.supplierId,c.normalizedVendorNumber));
  const receiptIds=[...new Set(c.items.map(x=>x.receiptId))];
  const [supplier,seq,duplicate,existing,stateOld,receipts,states]=await Promise.all([tx.get(company.collection('suppliers').doc(c.supplierId)),sequence(tx,company,'supplierInvoices','PINV'),tx.get(keyRef),tx.get(invoiceRef),tx.get(stateRef),Promise.all(receiptIds.map(id=>tx.get(company.collection('goodsReceipts').doc(id)))),Promise.all(receiptIds.map(id=>tx.get(company.collection('goodsReceiptStates').doc(id))))]);
  if(duplicate.exists)return conflict('رقم فاتورة المورد مسجل مسبقاً لهذا المورد.');if(existing.exists||stateOld.exists)return conflict('رقم طلب فاتورة المورد مستخدم.');
  const supplierName=nameOf(active(supplier.data(),'المورد'),'اسم المورد');
  const available=new Map(receiptIds.map((id,i)=>{
    const receipt=requireDoc(receipts[i].data(),'الاستلام'),state=requireDoc(states[i].data(),'حالة الاستلام');
    if(receipt.companyId!==c.companyId||receipt.supplierId!==c.supplierId||state.receiptId!==id||state.status!=='posted')return conflict('الاستلام ليس متاحاً أو لا يخص المورد المحدد.');
    const rows=receiptLines(receipt),billed=billedLines(state,rows);
    const expected=c.items.find(x=>x.receiptId===id)!.receiptRevision;checkRevision(state.revision,expected);
    return [id,{receipt,stateRef:states[i].ref,rows,billed,revision:expected}] as const;
  }));
  const items=c.items.map(line=>{
    const info=available.get(line.receiptId)!;const row=info.rows.find(x=>x.lineId===line.lineId),billed=info.billed.find(x=>x.lineId===line.lineId);
    if(!row||!billed||line.quantity>row.quantity-billed.billedQty)return conflict('الكمية المفوترة تتجاوز كمية الاستلام غير المفوترة.');
    billed.billedQty=plus(billed.billedQty,line.quantity);
    return {receiptId:line.receiptId,receiptNumber:text(info.receipt.receiptNumber,'رقم الاستلام',60,true),lineId:row.lineId,productId:row.productId,productName:row.productName,sku:row.sku,unit:row.unit,warehouseId:docId(info.receipt.warehouseId,'المخزن'),quantity:line.quantity,unitPrice:line.unitPrice,...lineAmounts(line.quantity,line.unitPrice,line.discount)};
  });
  const totals=summarizeLines(items,c.discount),status=totals.total===0?'settled':'open';
  // Immutable bill: receipt updates only billing projection, never stock or cash.
  tx.create(invoiceRef,{companyId:c.companyId,financeVersion:2,invoiceNumber:seq.number,supplierId:c.supplierId,supplierName,vendorInvoiceNumber:c.vendorInvoiceNumber,invoiceDate:c.invoiceDate,...(c.dueDate?{dueDate:c.dueDate}:{}),items,...totals,note:c.note,status:'posted',createdBy:uid,createdAt:now(),requestId:c.requestId});
  tx.create(keyRef,{supplierId:c.supplierId,normalizedVendorNumber:c.normalizedVendorNumber,invoiceId:invoiceRef.id,createdAt:now()});
  tx.create(stateRef,{invoiceId:invoiceRef.id,supplierId:c.supplierId,total:totals.total,paidAmount:0,remainingAmount:totals.total,status,revision:1,updatedAt:now()});
  for(const info of available.values())tx.update(info.stateRef,{billedLines:info.billed,revision:plus(info.revision,1),updatedAt:now()});
  tx.set(seq.ref,{lastNumber:seq.next});return {invoiceId:invoiceRef.id,invoiceNumber:seq.number,total:totals.total,paidAmount:0,remainingAmount:totals.total,status,revision:1};
}
async function recordSupplierPayment(tx:Transaction,company:DocumentReference,uid:string,c:Extract<ProcurementCommand,{kind:'supplierPayment'}>){
  const invoiceRef=company.collection('supplierInvoices').doc(c.invoiceId),stateRef=company.collection('supplierInvoiceStates').doc(c.invoiceId),paymentRef=company.collection('supplierPayments').doc(hash('supplier_payment',c.requestId));
  const [invoiceDoc,stateDoc,paymentDoc]=await Promise.all([tx.get(invoiceRef),tx.get(stateRef),tx.get(paymentRef)]);
  if(paymentDoc.exists)return conflict('رقم الدفعة مستخدم.');const invoice=requireDoc(invoiceDoc.data(),'فاتورة المورد'),state=requireDoc(stateDoc.data(),'حالة الذمة');
  if(invoice.companyId!==c.companyId||invoice.status!=='posted'||state.invoiceId!==c.invoiceId||state.supplierId!==invoice.supplierId||!['open','partial'].includes(String(state.status)))return conflict('فاتورة المورد غير متاحة للدفع.');
  checkRevision(state.revision,c.expectedRevision);const total=amount(invoice.total,'مجموع الفاتورة'),paid=amount(state.paidAmount,'المدفوع'),remaining=amount(state.remainingAmount,'المتبقي');
  if(state.total!==total||plus(paid,remaining)!==total)return conflict('إجماليات الذمة غير متطابقة.');if(c.amount>remaining)return conflict('المبلغ أكبر من المتبقي على المورد.');
  const supplierId=docId(invoice.supplierId,'المورد');if(!(await tx.get(company.collection('suppliers').doc(supplierId))).exists)return conflict('سجل المورد غير موجود. راجع الإدارة.');
  // A supplier may be inactive now: an existing payable can still be settled.
  // Pure recording of a human-confirmed prior payment; never initiate transfer.
  const paidAmount=plus(paid,c.amount),remainingAmount=remaining-c.amount,status=remainingAmount===0?'paid':'partial',revision=plus(c.expectedRevision,1),invoiceNumber=text(invoice.invoiceNumber,'رقم الفاتورة',60,true);
  tx.create(paymentRef,{companyId:c.companyId,financeVersion:2,direction:'supplier',origin:'supplier_payment',supplierId,supplierName:text(invoice.supplierName,'اسم المورد',120,true),supplierInvoiceId:c.invoiceId,invoiceNumber,vendorInvoiceNumber:text(invoice.vendorInvoiceNumber,'رقم فاتورة المورد',100,true),amount:c.amount,method:c.method,confirmedActual:true,note:c.note,createdBy:uid,createdAt:now(),requestId:c.requestId});
  tx.update(stateRef,{paidAmount,remainingAmount,status,revision,updatedAt:now()});return {paymentId:paymentRef.id,invoiceId:c.invoiceId,invoiceNumber,paidAmount,remainingAmount,status,revision};
}

// Called by the existing authenticated financialCommand endpoint. Same global
// request journal and per-company idempotency collection; no additional API.
export async function executeProcurementCommand(db:Firestore,uid:string,raw:unknown):Promise<DocumentData>{
  const c=parseProcurementCommand(raw),company=db.collection('companies').doc(c.companyId),commandRef=company.collection('financeCommands').doc(c.requestId),digest=hash(JSON.stringify(c));
  return db.runTransaction(async tx=>{
    const [member,config,companyDoc,prior]=await Promise.all([tx.get(company.collection('members').doc(uid)),tx.get(company.collection('financeControl').doc('config')),tx.get(company),tx.get(commandRef)]);
    if(!canExecuteProcurement(member.data()))throw new HttpsError('permission-denied','المشتريات من صلاحيات المالك أو المدير فقط.');
    if(companyDoc.data()?.status!=='active')return conflict('الشركة غير متاحة.');
    if(config.data()?.mode!=='server-v2'||config.data()?.procurementMvpEnabled!==true)return conflict('وحدة المشتريات الآمنة غير مفعّلة لهذه الشركة.');
    if(prior.exists){const p=prior.data()!;if(p.uid!==uid||p.digest!==digest)throw new HttpsError('already-exists','رقم الطلب مستخدم لأمر مختلف.');return p.result;}
    let result:DocumentData;
    switch(c.kind){
      case 'purchaseOrderCreate':result=await createOrder(tx,company,uid,c);break;
      case 'purchaseOrderUpdate':case 'purchaseOrderApprove':case 'purchaseOrderCancel':case 'purchaseOrderClose':result=await changeOrder(tx,company,uid,c);break;
      case 'purchaseReceipt':result=await receiveGoods(tx,company,uid,c);break;
      case 'purchaseReceiptReverse':result=await reverseReceipt(tx,company,uid,c);break;
      case 'supplierInvoice':result=await postBill(tx,company,uid,c);break;
      case 'supplierPayment':result=await recordSupplierPayment(tx,company,uid,c);break;
      default:return conflict('أمر المشتريات غير مدعوم.');
    }
    tx.create(commandRef,{uid,digest,kind:c.kind,result,createdAt:now()});return result;
  });
}
