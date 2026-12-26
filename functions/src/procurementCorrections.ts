import {createHash} from 'node:crypto';
import {FieldValue,type Firestore,type Transaction,type DocumentReference,type DocumentData} from 'firebase-admin/firestore';
import {HttpsError} from 'firebase-functions/v2/https';
import {amount,conflict,docId,plus,record,text} from './financePolicy';
import {canExecuteProcurement} from './procurementPolicy';
import {allocateCreditCaps,creditProjection,lineCredit,parseCorrection,payable,verifyPayable,type CorrectionCommand,type Payable} from './procurementCorrectionPolicy';
type Obj=Record<string,unknown>;
const now=()=>FieldValue.serverTimestamp();
const hash=(...parts:string[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const requireDoc=(data:Obj|undefined,label:string)=>data??conflict(label+' غير موجود.');
const key=(receiptId:string,lineId:string)=>JSON.stringify([receiptId,lineId]);
const checkDate=(date:string,minimum:unknown)=>{if(typeof minimum!=='string'||date<minimum)return conflict('تاريخ التصحيح يسبق المستند الأصلي.');};
function day(value:unknown){
 const d=value&&typeof value==='object'&&'toDate' in value&&typeof value.toDate==='function'?value.toDate():value;if(!(d instanceof Date)||!Number.isFinite(d.getTime()))return conflict('تاريخ تسجيل الدفعة غير موثق.');
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Baghdad',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(d);return ['year','month','day'].map(x=>parts.find(p=>p.type===x)?.value??'').join('-');
}
async function sequence(tx:Transaction,company:DocumentReference,collection:string,prefix:string){const ref=company.collection('sequences').doc(collection),snap=await tx.get(ref),last=snap.exists?amount(snap.data()?.lastNumber,'التسلسل'):999;if(last<999)return conflict('تسلسل غير صالح.');const next=plus(last,1);return{ref,next,number:prefix+'-'+next};}
type Context={tx:Transaction;company:DocumentReference;uid:string;invoice:Obj;state:Obj;stateRef:DocumentReference;projection:Payable;common:Obj};
async function credit(ctx:Context,c:Extract<CorrectionCommand,{kind:'supplierCredit'}>){
 const {tx,company,uid,invoice,state,stateRef,projection,common}=ctx;
 const rows=allocateCreditCaps(invoice),prior=creditProjection(rows,state);
 if(state.lastCreditDate!==undefined)checkDate(c.date,state.lastCreditDate);
 const creditRef=company.collection('supplierCredits').doc(c.requestId),vendorKey=company.collection('supplierCreditKeys').doc(hash(String(common.supplierId),c.normalizedVendorNumber));
 const receiptIds=[...new Set(c.items.map(r=>r.receiptId))],receiptRefs=receiptIds.map(id=>company.collection('goodsReceipts').doc(id)),receivedStates=receiptIds.map(id=>company.collection('goodsReceiptStates').doc(id));
 const [existing,duplicate,seq,receipts,states]=await Promise.all([tx.get(creditRef),tx.get(vendorKey),sequence(tx,company,'supplierCredits','PCR'),Promise.all(receiptRefs.map(ref=>tx.get(ref))),Promise.all(receivedStates.map(ref=>tx.get(ref)))]);
 if(existing.exists||duplicate.exists)return conflict('إشعار المورد الدائن مسجل مسبقاً.');
 const byReceipt=new Map(receiptIds.map((id,i)=>{
   const receipt=requireDoc(receipts[i].data(),'الاستلام'),stored=requireDoc(states[i].data(),'حالة الاستلام');
   if(receipt.companyId!==c.companyId||receipt.supplierId!==common.supplierId||stored.receiptId!==id||stored.status!=='posted'||!Array.isArray(receipt.items)||!Array.isArray(stored.billedLines))return conflict('مرجع الاستلام غير مطابق.');
   const billed=new Map<string,number>(),quantities=new Map<string,{quantity:number;productId:string}>();
   for(const raw of receipt.items){const row=record(raw,'سطر الاستلام'),lineId=docId(row.lineId,'السطر');if(quantities.has(lineId))return conflict('سطر استلام مكرر.');quantities.set(lineId,{quantity:amount(row.quantity,'كمية الاستلام',true),productId:docId(row.productId,'الصنف')});}
   for(const raw of stored.billedLines){const row=record(raw,'سطر مفوتر'),lineId=docId(row.lineId,'السطر'),quantity=amount(row.billedQty,'الكمية المفوترة'),original=quantities.get(lineId);if(!original||quantity>original.quantity||billed.has(lineId))return conflict('حالة الاستلام المفوتر متضاربة.');billed.set(lineId,quantity);}
   if(billed.size!==quantities.size)return conflict('حالة الأسطر المفوترة ناقصة.');
   const returned=new Map<string,number>();
   if(stored.returnedLines!==undefined){if(!Array.isArray(stored.returnedLines)||stored.returnedLines.length!==quantities.size)return conflict('حالة المرتجع غير مكتملة.');for(const raw of stored.returnedLines){const row=record(raw,'مرتجع الاستلام'),lineId=docId(row.lineId,'السطر'),qty=amount(row.returnedQty,'الكمية المعادة');if(!billed.has(lineId)||qty>billed.get(lineId)!||returned.has(lineId))return conflict('حالة المرتجعات متضاربة.');returned.set(lineId,qty);}}
   else for(const lineId of quantities.keys())returned.set(lineId,0);
   const info={receipt,stored,billed,quantities,returned,ref:states[i].ref,changed:false};return[id,info] as const;
 }));
 let total=0;const items=c.items.map(line=>{
   const row=rows.find(r=>key(r.receiptId,r.lineId)===key(line.receiptId,line.lineId)),p=prior.find(r=>key(r.receiptId,r.lineId)===key(line.receiptId,line.lineId));if(!row||!p)return conflict('السطر لا يخص فاتورة المورد الأصلية.');
   const info=byReceipt.get(line.receiptId)!,original=info.quantities.get(line.lineId);if(!original||original.productId!==row.productId||info.receipt.warehouseId!==row.warehouseId||info.billed.get(line.lineId)!<row.quantity)return conflict('السطر المفوتر لا يطابق الاستلام.');
   const creditAmount=lineCredit(row,p,line.quantity);total=plus(total,creditAmount);p.creditedQty=plus(p.creditedQty,line.quantity);p.creditedAmount=plus(p.creditedAmount,creditAmount);
   if(line.physicallyReturned){const returned=plus(info.returned.get(line.lineId)!,line.quantity);if(returned>info.billed.get(line.lineId)!)return conflict('المرتجع يتجاوز الكمية المفوترة في الاستلام.');info.returned.set(line.lineId,returned);info.changed=true;p.returnedQty=plus(p.returnedQty,line.quantity);}
   return{...line,receiptNumber:text(info.receipt.receiptNumber,'رقم الاستلام',60,true),productId:row.productId,productName:row.productName,warehouseId:row.warehouseId,unit:row.unit,creditAmount};
 });
 if(c.creditAmount!==total)return conflict('قيمة إشعار المورد الدائن لا تطابق القيمة المتاحة من الفاتورة الأصلية بعد الخصومات. راجع الكميات والمبلغ.');
 if(total===0&&!items.some(x=>x.physicallyReturned))return conflict('لا يوجد أثر مالي أو مرتجع فعلي.');
 const balances=new Map<string,{warehouseId:string;productId:string;quantity:number;ref:DocumentReference}>();
 for(const row of items.filter(x=>x.physicallyReturned)){const id=row.warehouseId+'_'+row.productId,existing=balances.get(id);if(existing&&(existing.warehouseId!==row.warehouseId||existing.productId!==row.productId))return conflict('تعارض مفاتيح رصيد المخزون.');balances.set(id,{warehouseId:row.warehouseId,productId:row.productId,quantity:plus(existing?.quantity??0,row.quantity),ref:company.collection('warehouseStock').doc(id)});}
 const requests=[...balances.values()],stocks=await Promise.all(requests.map(r=>tx.get(r.ref)));
 const inventory=requests.map((row,i)=>{const data=stocks[i].data();if(!data||data.warehouseId!==row.warehouseId||data.productId!==row.productId)return conflict('رصيد مخزن المرتجع غير موثق.');const before=amount(data.quantity,'الرصيد');if(before<row.quantity)return conflict('الرصيد لا يكفي للمرتجع الفعلي. لا يسمح برصيد سالب.');return{...row,before,after:before-row.quantity};});
 const updated=payable(amount(invoice.total,'مجموع الفاتورة'),plus(projection.creditAmount,total),projection.paidAmount,projection.refundedAmount),revision=plus(c.expectedRevision,1);
 tx.create(creditRef,{...common,creditNumber:seq.number,vendorCreditNumber:c.vendorCreditNumber,creditDate:c.date,creditAmount:total,liabilityCancelled:projection.remainingAmount-updated.remainingAmount,creditBalanceCreated:updated.supplierCreditBalance-projection.supplierCreditBalance,items,reason:c.reason,confirmedVendorCredit:true,createdBy:uid,createdAt:now(),requestId:c.requestId});
 tx.create(vendorKey,{supplierId:common.supplierId,creditId:creditRef.id,normalizedVendorNumber:c.normalizedVendorNumber,createdAt:now()});
 tx.update(stateRef,{...updated,creditLines:prior,lastCreditDate:c.date,revision,updatedAt:now()});
 for(const info of byReceipt.values())if(info.changed)tx.update(info.ref,{returnedLines:[...info.returned].map(([lineId,returnedQty])=>({lineId,returnedQty})),revision:plus(amount(info.stored.revision,'إصدار الاستلام',true),1),updatedAt:now()});
 for(const row of inventory){tx.set(row.ref,{warehouseId:row.warehouseId,productId:row.productId,quantity:row.after,updatedAt:now()});tx.create(company.collection('inventoryMovements').doc(hash('supplier_return',c.requestId,row.warehouseId,row.productId)),{warehouseId:row.warehouseId,productId:row.productId,type:'supplier_return',quantity:-row.quantity,beforeQuantity:row.before,afterQuantity:row.after,referenceType:'supplier_return',referenceId:creditRef.id,note:seq.number,createdBy:uid,createdAt:now(),requestId:c.requestId});}
 tx.set(seq.ref,{lastNumber:seq.next});return{creditId:creditRef.id,creditNumber:seq.number,invoiceId:c.invoiceId,invoiceNumber:common.invoiceNumber,...updated,revision};
}
async function refund(ctx:Context,c:Extract<CorrectionCommand,{kind:'supplierRefund'}>){
 const {tx,company,uid,invoice,state,stateRef,projection,common}=ctx;
 checkDate(c.date,state.lastCreditDate);
 if(c.amount>projection.supplierCreditBalance)return conflict('المبلغ المسترد يتجاوز رصيد المورد الدائن لهذه الفاتورة.');
 const ref=company.collection('supplierRefunds').doc(hash('supplier_refund',c.requestId)),snapshot=await tx.get(ref);if(snapshot.exists)return conflict('رقم استرداد المبلغ مستخدم.');
 const updated=payable(amount(invoice.total,'مجموع الفاتورة'),projection.creditAmount,projection.paidAmount,plus(projection.refundedAmount,c.amount)),revision=plus(c.expectedRevision,1);
 tx.create(ref,{...common,origin:'supplier_refund',direction:'supplier_refund',amount:c.amount,method:c.method,actualDate:c.date,confirmedActual:true,reason:c.reason,createdBy:uid,createdAt:now(),requestId:c.requestId});
 tx.update(stateRef,{...updated,revision,updatedAt:now()});return{refundId:ref.id,invoiceId:c.invoiceId,invoiceNumber:common.invoiceNumber,...updated,revision};
}
async function paymentCorrection(ctx:Context,c:Extract<CorrectionCommand,{kind:'supplierPaymentCorrection'}>){
 const {tx,company,uid,invoice,stateRef,projection,common}=ctx;
 if(projection.refundedAmount>0)return conflict('استُرد مال فعلي لهذه الفاتورة. تصحيح الدفعة يحتاج مراجعة محاسبية منفصلة.');
 const paymentRef=company.collection('supplierPayments').doc(c.paymentId),ref=company.collection('supplierPaymentCorrections').doc(c.paymentId);
 const [paymentDoc,prior]=await Promise.all([tx.get(paymentRef),tx.get(ref)]);if(prior.exists)return conflict('هذه الدفعة مصححة بالفعل.');
 const payment=requireDoc(paymentDoc.data(),'الدفعة الأصلية');
 if(payment.companyId!==c.companyId||payment.financeVersion!==2||payment.supplierInvoiceId!==c.invoiceId||payment.supplierId!==common.supplierId||payment.origin!=='supplier_payment'||payment.direction!=='supplier'||payment.confirmedActual!==true||payment.amount!==c.amount||payment.method!==c.method)return conflict('المبلغ أو الطريقة أو الرابط لا يطابق الدفعة الأصلية.');
 checkDate(c.date,day(payment.createdAt));if(c.amount>projection.paidAmount)return conflict('مبلغ الدفعة الأصلية يتجاوز المدفوع المسجل.');
 const updated=payable(amount(invoice.total,'مجموع الفاتورة'),projection.creditAmount,projection.paidAmount-c.amount,projection.refundedAmount),revision=plus(c.expectedRevision,1);
 tx.create(ref,{...common,origin:'supplier_payment_correction',direction:'supplier_payment_correction',paymentId:c.paymentId,amount:c.amount,method:c.method,correctionDate:c.date,originalPostedAt:payment.createdAt,confirmedErroneousRecord:true,actualMoneyReceived:false,reason:c.reason,createdBy:uid,createdAt:now(),requestId:c.requestId});
 tx.update(stateRef,{...updated,revision,updatedAt:now()});return{paymentId:c.paymentId,correctionId:ref.id,invoiceId:c.invoiceId,invoiceNumber:common.invoiceNumber,...updated,revision};
}
export async function executeProcurementCorrection(db:Firestore,uid:string,raw:unknown):Promise<DocumentData>{
 const c=parseCorrection(raw),company=db.collection('companies').doc(c.companyId),commandRef=company.collection('financeCommands').doc(c.requestId),digest=hash(JSON.stringify(c));
 return db.runTransaction(async tx=>{
   const [member,config,companyDoc,prior]=await Promise.all([tx.get(company.collection('members').doc(uid)),tx.get(company.collection('financeControl').doc('config')),tx.get(company),tx.get(commandRef)]);
   if(!canExecuteProcurement(member.data()))throw new HttpsError('permission-denied','تصحيح المشتريات من صلاحيات المالك أو المدير فقط.');
   if(companyDoc.data()?.status!=='active'||config.data()?.mode!=='server-v2'||config.data()?.procurementMvpEnabled!==true||config.data()?.procurementCorrectionsEnabled!==true)return conflict('تصحيحات المشتريات غير مفعّلة لهذه الشركة.');
   if(prior.exists){const p=prior.data()!;if(p.uid!==uid||p.digest!==digest)throw new HttpsError('already-exists','رقم الطلب مستخدم لأمر مختلف.');return p.result;}
   const invoiceRef=company.collection('supplierInvoices').doc(c.invoiceId),stateRef=company.collection('supplierInvoiceStates').doc(c.invoiceId),[invoiceDoc,stateDoc]=await Promise.all([tx.get(invoiceRef),tx.get(stateRef)]);
   const invoice=requireDoc(invoiceDoc.data(),'فاتورة المورد'),state=requireDoc(stateDoc.data(),'حالة الذمة');
   if(invoice.companyId!==c.companyId||invoice.financeVersion!==2||invoice.status!=='posted'||state.invoiceId!==c.invoiceId||state.supplierId!==invoice.supplierId)return conflict('فاتورة المورد غير موثقة.');
   if(state.revision!==c.expectedRevision)return conflict('تغير السجل. حدّث السجل قبل طلب جديد.');
   checkDate(c.date,invoice.invoiceDate);const projection=verifyPayable(invoice,state);
   const supplierId=docId(invoice.supplierId,'المورد');if(!(await tx.get(company.collection('suppliers').doc(supplierId))).exists)return conflict('سجل المورد غير موجود.');
   const common={companyId:c.companyId,financeVersion:2,supplierId,supplierName:text(invoice.supplierName,'اسم المورد',120,true),invoiceId:c.invoiceId,invoiceNumber:text(invoice.invoiceNumber,'رقم الفاتورة',60,true),vendorInvoiceNumber:text(invoice.vendorInvoiceNumber,'رقم فاتورة المورد',100,true)};
   const ctx={tx,company,uid,invoice,state,stateRef,projection,common};
   const result=c.kind==='supplierCredit'?await credit(ctx,c):c.kind==='supplierRefund'?await refund(ctx,c):await paymentCorrection(ctx,c);
   tx.create(commandRef,{uid,digest,kind:c.kind,result,createdAt:now()});return result;
 });
}
