import {postStockOperation} from './stockOperations';
import {createHash} from 'node:crypto';
import {FieldValue,Timestamp,type Firestore,type Transaction,type DocumentReference,type DocumentData} from 'firebase-admin/firestore';
import {HttpsError,onCall} from 'firebase-functions/v2/https';
import {isCorrectionCommand} from './procurementCorrectionPolicy';
import {executeProcurementCorrection} from './procurementCorrections';
import {isProcurementCommand} from './procurementPolicy';
import {executeProcurementCommand} from './procurementCommands';
import {amount,canExecuteFinance,conflict,docId,ensureCreditLimit,isAmount,parseFinanceCommand,plus,record,refundStatus,returnAmounts,saleBalance,text,type FinanceCommand,type Tender} from './financePolicy';
type SaleCommand=Extract<FinanceCommand,{kind:'sale'}>;
type Obj=Record<string,unknown>;
const now=()=>FieldValue.serverTimestamp();
const stockKey=(warehouse:string,product:string)=>warehouse+'_'+product;
const idFrom=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const dateStamp=(s:string)=>Timestamp.fromDate(new Date(s+'T09:00:00Z'));
function nameOf(data:Obj,label:string) {return text(data.name,label,120,true);}
function active(data:Obj|undefined,label:string):Obj{if(!data||data.status!=='active')return conflict(label+' غير متاح.');return data;}
function stockQuantity(data:Obj|undefined,warehouseId:string,productId:string){
  if(!data)return 0;
  if(data.warehouseId!==warehouseId||data.productId!==productId||typeof data.quantity!=='number'||!Number.isSafeInteger(data.quantity))return conflict('رصيد المخزون غير صالح أو متضارب.');
  return data.quantity;
}
function saleProjection(data:Obj){return {invoiceNumber:text(data.invoiceNumber,'رقم الفاتورة',60,true),...(typeof data.customerId==='string'?{customerId:docId(data.customerId,'العميل')}:{}) ,customerName:typeof data.customerName==='string'?data.customerName:'بدون عميل مسجل'};}
function saleTenderFields(data:Obj,method:Tender,increase:number) {
  // Historical receipts before the cutover did not preserve reliable tender
  // detail. Never relabel that historical total as a cash or transfer amount.
  if(data.financeVersion!==2)return {};
  const cash=amount(data.tenderCashAmount,'مجموع النقدي'),transfer=amount(data.tenderTransferAmount,'مجموع التحويل');
  if(plus(cash,transfer)!==saleBalance(data).paidAmount)return conflict('مجموع طرق الدفع غير مطابق للدفعات.');
  return {tenderCashAmount:method==='cash'?plus(cash,increase):cash,tenderTransferAmount:method==='transfer'?plus(transfer,increase):transfer};
}
function receipt(tx:Transaction,company:DocumentReference,saleId:string,invoice:Obj,uid:string,requestId:string,method:Tender,amountValue:number,origin:'initial'|'collection'){
  if(amountValue<=0)return;
  tx.create(company.collection('payments').doc(idFrom('receipt',requestId)),{
    ...saleProjection(invoice),saleId,amount:amountValue,method,direction:'customer',origin,financeVersion:2,requestId,createdBy:uid,createdAt:now(),
  });
}
async function customerLock(tx:Transaction,company:DocumentReference,customerId:string|undefined){
  if(!customerId)return null;
  const lock=company.collection('financeCustomerLocks').doc(customerId);
  await tx.get(lock);return lock;
}
function touchLock(tx:Transaction,lock:DocumentReference|null){if(lock)tx.set(lock,{updatedAt:now()});}
async function createSale(tx:Transaction,company:DocumentReference,companyData:Obj,member:Obj,uid:string,c:SaleCommand){
  if(c.stockOverrideReason && member.role!=='owner' && member.role!=='admin')throw new HttpsError('permission-denied','تجاوز المخزون يحتاج موافقة المالك أو المدير.');
  const saleRef=company.collection('sales').doc(c.requestId);
  const sequenceRef=company.collection('sequences').doc('sales');
  const warehouseIds=[...new Set([c.warehouseId,...c.items.map(x=>x.warehouseId)])];
  const warehouseRefs=warehouseIds.map(id=>company.collection('warehouses').doc(id));
  const products=c.items.map(x=>company.collection('products').doc(x.productId));
  const stocks=c.items.map(x=>company.collection('warehouseStock').doc(stockKey(x.warehouseId,x.productId)));
  if(new Set(stocks.map(s=>s.id)).size!==stocks.length)return conflict('رموز المخزون متضاربة.');
  const customerRef=c.customerId?company.collection('customers').doc(c.customerId):null;
  const [sequence,existingSale,customer,warehouses,productDocs,stockDocs]=await Promise.all([
    tx.get(sequenceRef),tx.get(saleRef),customerRef?tx.get(customerRef):Promise.resolve(null),
    Promise.all(warehouseRefs.map(ref=>tx.get(ref))),Promise.all(products.map(ref=>tx.get(ref))),Promise.all(stocks.map(ref=>tx.get(ref))),
  ]);
  if(existingSale.exists)return conflict('رقم الطلب مستخدم بالفعل في فاتورة قديمة.');
  const warehouseNames=new Map(warehouses.map((w,i)=>[warehouseIds[i],nameOf(active(w.data(),'المخزن'),'اسم المخزن')]));
  const customerData=customerRef?active(customer?.data(),'العميل'):undefined;
  const lock=await customerLock(tx,company,c.customerId);
  let subtotal=0,totalLineDiscount=0;
  const lines=c.items.map((row,i)=>{
    const data=active(productDocs[i].data(),'الصنف');
    const productName=nameOf(data,'اسم الصنف');
    const service=data.itemType==='service'||(typeof data.unit==='string'&&data.unit.trim()==='خدمة');
    if(data.itemType!==undefined&&data.itemType!=='product'&&data.itemType!=='service')return conflict('نوع الصنف غير صالح.');
    const available=stockQuantity(stockDocs[i].data(),row.warehouseId,row.productId);
    if(!service&&available<row.quantity&&!c.stockOverrideReason)return conflict('المخزون غير كافٍ: '+productName);
    const unitPrice=row.unitPrice??amount(data.salePrice,'سعر الصنف');
    const gross=unitPrice*row.quantity;if(!Number.isSafeInteger(gross)||row.discount>gross)return conflict('إجمالي السطر أو الخصم غير صالح.');
    subtotal=plus(subtotal,gross);totalLineDiscount=plus(totalLineDiscount,row.discount);
    const unitCost=isAmount(data.purchasePrice)?data.purchasePrice:undefined;
    return {snapshot:{productId:row.productId,warehouseId:row.warehouseId,warehouseName:warehouseNames.get(row.warehouseId)!,itemType:service?'service':'product',productName,unit:typeof data.unit==='string'?data.unit:'',quantity:row.quantity,unitPrice,...(unitCost===undefined?{}:{unitCost}),discount:row.discount,total:gross-row.discount,stockOverride:!service&&available<row.quantity},available,service};
  });
  const discount=plus(totalLineDiscount,c.discount);if(discount>subtotal)return conflict('الخصم أكبر من إجمالي الفاتورة.');
  const total=subtotal-discount;
  if(c.paidAmount>total)return conflict('المبلغ المدفوع أكبر من إجمالي الفاتورة.');
  const remainingAmount=total-c.paidAmount;
  if(remainingAmount>0&&!c.customerId)return conflict('البيع الآجل يحتاج عميل مسجل.');
  if(remainingAmount>0&&customerData?.creditLimit!==undefined){
    // All v2 writes for a customer serialize on the same lock, including
    // old posted balances, so two concurrent credit sales cannot both pass.
    const outstandingDocs=await tx.get(company.collection('sales').where('customerId','==',c.customerId));
    let outstanding=0;
    for(const doc of outstandingDocs.docs){const data=doc.data();if(data.status==='posted')outstanding=plus(outstanding,saleBalance(data).remainingAmount);}
    ensureCreditLimit(customerData.creditLimit,outstanding,remainingAmount);
  }
  const last=sequence.exists?amount(sequence.data()?.lastNumber,'تسلسل الفواتير'):999;
  if(last<999)return conflict('تسلسل الفواتير غير صالح.');
  const next=plus(last,1);
  const invoiceNumber='INV-'+next;
  const customerName=customerData?nameOf(customerData,'اسم العميل'):'بدون عميل مسجل';
  const customerPhone=typeof customerData?.phoneNumber==='string'?customerData.phoneNumber:undefined;
  const sellerIdentity={name:nameOf(companyData,'اسم الشركة'),...(typeof companyData.logoUrl==='string'&&/^https:\/\//.test(companyData.logoUrl)?{logoUrl:companyData.logoUrl}:{})};
  const snapshot={
    financeVersion:2,companyId:c.companyId,invoiceNumber, ...(c.customerId?{customerId:c.customerId}:{}),customerName,...(customerPhone?{customerPhone}:{}),
    invoiceDate:dateStamp(c.invoiceDate),...(remainingAmount>0&&c.dueDate?{dueDate:dateStamp(c.dueDate)}:{}),
    warehouseId:c.warehouseId,warehouseName:warehouseNames.get(c.warehouseId)!,sellerIdentity,status:'posted',
    items:lines.map(x=>x.snapshot),subtotal,discount,total,initialPaidAmount:c.paidAmount,initialRemainingAmount:remainingAmount,
    paidAmount:c.paidAmount,remainingAmount,paymentMethod:c.paymentMethod,
    // Preserve legacy alias semantics for old readers; actual tender is explicit.
    cashAmount:c.paidAmount,creditAmount:remainingAmount,tenderCashAmount:c.paymentMethod==='cash'?c.paidAmount:0,tenderTransferAmount:c.paymentMethod==='transfer'?c.paidAmount:0,
    ...(c.note?{note:c.note}:{}),...(lines.some(l=>l.snapshot.stockOverride)?{stockOverrideApproved:true,stockOverrideBy:uid,stockOverrideReason:c.stockOverrideReason!}:{}),
    createdBy:uid,createdAt:now(),soldAt:now(),updatedAt:now(),requestId:c.requestId,
  };
  tx.create(saleRef,snapshot);
  tx.set(sequenceRef,{lastNumber:next,saleId:saleRef.id});
  for(const [i,line] of lines.entries()){
    if(line.service)continue;
    const row=line.snapshot;
    tx.set(stocks[i],{productId:row.productId,warehouseId:row.warehouseId,quantity:plus(line.available,-row.quantity),updatedAt:now()});
    tx.create(company.collection('inventoryMovements').doc(idFrom('sale',c.requestId,String(i))),{
      productId:row.productId,warehouseId:row.warehouseId,type:'sale',quantity:-row.quantity,referenceType:'sale',referenceId:saleRef.id,createdBy:uid,createdAt:now(),note:invoiceNumber,
    });
  }
  if(c.paymentMethod!=='debt')receipt(tx,company,saleRef.id,snapshot,uid,c.requestId,c.paymentMethod,c.paidAmount,'initial');
  touchLock(tx,lock);
  return {saleId:saleRef.id,invoiceNumber,total,paidAmount:c.paidAmount,remainingAmount};
}
async function changeSale(tx:Transaction,company:DocumentReference,uid:string,c:Exclude<FinanceCommand,{kind:'sale'|'stock'|'transferStock'|'countStock'}>){
  const saleRef=company.collection('sales').doc(c.saleId);
  const snap=await tx.get(saleRef);const data=snap.data();
  if(!data||data.companyId!==c.companyId)return conflict('الفاتورة غير متاحة.');
  const balance=saleBalance(data);
  const projection=saleProjection(data);
  const lock=await customerLock(tx,company,projection.customerId);
  const creditRef=company.collection('creditNotes').doc(c.saleId);
  if(c.kind==='refund'){
    const [credit,refundState]=await Promise.all([tx.get(creditRef),tx.get(company.collection('refundStates').doc(c.saleId))]);
    const note=credit.data(),state=refundState.data();
    if(data.status!=='returned'||!note||!state||note.saleId!==c.saleId||state.saleId!==c.saleId)return conflict('لا يوجد مستند إرجاع موثوق لهذه الفاتورة.');
    const due=amount(note.refundDue,'رصيد الرد'),paid=amount(state.refundedAmount,'الرد المسجل');
    if(c.amount>due-paid)return conflict('المبلغ أكبر من المبلغ المتبقي للرد.');
    const refundedAmount=plus(paid,c.amount),status=refundStatus(due,refundedAmount);
    tx.create(company.collection('refunds').doc(idFrom('refund',c.requestId)),{...projection,saleId:c.saleId,creditNoteId:creditRef.id,creditNumber:note.creditNumber,amount:c.amount,method:c.method,reason:c.reason,direction:'refund',financeVersion:2,requestId:c.requestId,createdBy:uid,createdAt:now()});
    tx.update(refundState.ref,{refundedAmount,refundStatus:status,updatedAt:now()});
    tx.update(saleRef,{'creditNote.refundedAmount':refundedAmount,'creditNote.refundStatus':status,updatedAt:now()});
    return {saleId:c.saleId,creditNoteId:creditRef.id,refundDue:due,refundedAmount,refundStatus:status};
  }
  if(data.status!=='posted')return conflict('الفاتورة غير متاحة لهذا الإجراء.');
  if(c.kind==='collect'){
    if(c.amount>balance.remainingAmount)return conflict('مبلغ الدفعة أكبر من المتبقي.');
    const paidAmount=plus(balance.paidAmount,c.amount),remainingAmount=balance.remainingAmount-c.amount;
    receipt(tx,company,c.saleId,data,uid,c.requestId,c.method,c.amount,'collection');
    tx.update(saleRef,{...saleTenderFields(data,c.method,c.amount),paidAmount,remainingAmount,cashAmount:paidAmount,creditAmount:remainingAmount,updatedAt:now()});
    touchLock(tx,lock);
    return {saleId:c.saleId,paidAmount,remainingAmount};
  }
  if(c.kind==='dueDate'){
    if(balance.remainingAmount<=0)return conflict('لا يوجد متبقي على الفاتورة.');
    if(c.dueDate && data.invoiceDate instanceof Timestamp && c.dueDate<data.invoiceDate.toDate().toISOString().slice(0,10))return conflict('تاريخ الاستحقاق قبل تاريخ الفاتورة.');
    tx.update(saleRef,{dueDate:c.dueDate?dateStamp(c.dueDate):FieldValue.delete(),updatedAt:now()});
    return {saleId:c.saleId,dueDate:c.dueDate};
  }
  const existingCredit=await tx.get(creditRef);
  if(existingCredit.exists)return conflict('يوجد بالفعل مستند إرجاع لهذه الفاتورة.');
  if(!Array.isArray(data.items)||!data.items.length||data.items.length>50)return conflict('بيانات الأصناف غير مكتملة للإرجاع.');
  const items=data.items.map(x=>{
    const row=record(x,'الصنف');
    return {...row,productId:docId(row.productId,'الصنف'),warehouseId:docId(row.warehouseId??data.warehouseId,'المخزن'),quantity:amount(row.quantity,'الكمية',true),itemType:row.itemType==='service'||(typeof row.unit==='string'&&row.unit.trim()==='خدمة')?'service':row.itemType??'product'};
  });
  // Aggregate per stock key to make even legacy duplicate lines safe.
  const sums=new Map<string,{productId:string;warehouseId:string;quantity:number}>();
  for(const item of items){
    if(item.itemType==='service')continue;
    if(item.itemType!=='product')return conflict('نوع الصنف غير صالح.');
    const key=stockKey(item.warehouseId,item.productId);const old=sums.get(key);
    if(old&&(old.productId!==item.productId||old.warehouseId!==item.warehouseId))return conflict('رموز المخزون متضاربة.');
    sums.set(key,{productId:item.productId,warehouseId:item.warehouseId,quantity:plus(old?.quantity??0,item.quantity)});
  }
  const stockRows=[...sums.values()];
  const refs=stockRows.map(row=>company.collection('warehouseStock').doc(stockKey(row.warehouseId,row.productId)));
  const stocks=await Promise.all(refs.map(ref=>tx.get(ref)));
  const result=returnAmounts(data);
  const creditNumber='CR-'+projection.invoiceNumber;
  const issued={...projection,saleId:c.saleId,creditNumber,total:result.total,receivableCancelled:result.receivableCancelled,refundDue:result.refundDue,reason:c.reason,financeVersion:2,createdBy:uid,createdAt:now(),requestId:c.requestId,items:data.items,...(data.sellerIdentity&&typeof data.sellerIdentity==='object'?{sellerIdentity:data.sellerIdentity}:{})};
  tx.create(creditRef,issued);
  tx.create(company.collection('refundStates').doc(c.saleId),{saleId:c.saleId,refundedAmount:0,refundStatus:result.refundStatus,updatedAt:now()});
  tx.update(saleRef,{status:'returned',creditNote:{id:creditRef.id,saleId:c.saleId,invoiceNumber:projection.invoiceNumber,creditNumber,...result,createdAt:now()},updatedAt:now()});
  stockRows.forEach((row,i)=>{
    tx.set(refs[i],{productId:row.productId,warehouseId:row.warehouseId,quantity:plus(stockQuantity(stocks[i].data(),row.warehouseId,row.productId),row.quantity),updatedAt:now()});
    tx.create(company.collection('inventoryMovements').doc(idFrom('return',c.requestId,String(i))),{productId:row.productId,warehouseId:row.warehouseId,type:'return',quantity:row.quantity,referenceId:c.saleId,referenceType:'sale',creditNoteId:creditRef.id,note:creditNumber,createdBy:uid,createdAt:now()});
  });
  touchLock(tx,lock);
  return {saleId:c.saleId,creditNoteId:creditRef.id,creditNumber,...result};
}
async function adjustStock(tx:Transaction,company:DocumentReference,uid:string,c:Extract<FinanceCommand,{kind:'stock'}>){
  const ref=company.collection('warehouseStock').doc(stockKey(c.warehouseId,c.productId));
  const [warehouse,product,stock]=await Promise.all([tx.get(company.collection('warehouses').doc(c.warehouseId)),tx.get(company.collection('products').doc(c.productId)),tx.get(ref)]);
  active(warehouse.data(),'المخزن');
  const productData=active(product.data(),'الصنف');
  if(productData.itemType==='service'||(typeof productData.unit==='string'&&productData.unit.trim()==='خدمة'))return conflict('الخدمات لا تملك مخزوناً.');
  const quantity=plus(stockQuantity(stock.data(),c.warehouseId,c.productId),c.quantity);
  tx.set(ref,{warehouseId:c.warehouseId,productId:c.productId,quantity,updatedAt:now()});
  tx.create(company.collection('inventoryMovements').doc(idFrom('adjustment',c.requestId)),{warehouseId:c.warehouseId,productId:c.productId,type:'adjustment',quantity:c.quantity,referenceType:'adjustment',note:'إدخال كمية مخزون',createdBy:uid,createdAt:now(),requestId:c.requestId});
  return {quantity};
}
export async function executeFinancialCommand(db:Firestore,uid:string,raw:unknown):Promise<DocumentData>{
  if(isCorrectionCommand(raw))return executeProcurementCorrection(db,uid,raw);
  if(isProcurementCommand(raw))return executeProcurementCommand(db,uid,raw);
  const c=parseFinanceCommand(raw);
  const company=db.collection('companies').doc(c.companyId);
  const commandRef=company.collection('financeCommands').doc(c.requestId);
  const digest=idFrom(JSON.stringify(c));
  return db.runTransaction(async tx=>{
    const [member,config,companySnapshot,prior]=await Promise.all([tx.get(company.collection('members').doc(uid)),tx.get(company.collection('financeControl').doc('config')),tx.get(company),tx.get(commandRef)]);
    const actor=member.data(),companyData=companySnapshot.data();
    if(!canExecuteFinance(actor,c.kind)||!actor)throw new HttpsError('permission-denied','لا تملك صلاحية هذا الإجراء.');
    if(!companyData||companyData.status!=='active')return conflict('الشركة غير متاحة.');
    if(config.data()?.mode!=='server-v2')return conflict('لم تُفعَّل المعاملات المالية الآمنة لهذه الشركة بعد.');
    if(prior.exists){
      const p=prior.data()!;
      if(p.uid!==uid||p.digest!==digest)throw new HttpsError('already-exists','رقم الطلب مستخدم لأمر مختلف.');
      return p.result;
    }
    const result=c.kind==='sale'?await createSale(tx,company,companyData,actor,uid,c)
      :c.kind==='stock'?await adjustStock(tx,company,uid,c):c.kind==='transferStock'||c.kind==='countStock'?await postStockOperation(tx,company,uid,c):await changeSale(tx,company,uid,c);
    tx.create(commandRef,{uid,digest,kind:c.kind,result,createdAt:now()});
    return result;
  });
}
export function makeFinanceCallable(db:Firestore){
  return onCall({minInstances:0,maxInstances:3},async request=>{
    if(!request.auth)throw new HttpsError('unauthenticated','تسجيل الدخول مطلوب.');
    return executeFinancialCommand(db,request.auth.uid,request.data);
  });
}
