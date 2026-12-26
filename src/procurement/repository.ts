import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import {decodeTender,observedLedgerDate,verifiesPaymentCorrection} from '../reports/ledgerModel';
import { collection,doc,documentId,getDocFromServer,getDocsFromServer,limit,orderBy,query,startAfter,where } from '../sales/firestoreApi';
import { masterDataRepository } from '../masterData/repository';
import { productRepository,type ProductRecord } from '../products/repository';
import { executeFinanceCommand, inspectPendingFinanceRequest, FinanceCommandError } from '../finance/commandClient';
import type { MasterRecord } from '../masterData/repository';
import { decodeCorrection,decodeInvoice,decodeOrder,decodePayment,decodeReceipt,type Choice,type CommandBody,type CorrectionRecord,type CorrectionView,type GoodsReceipt,type MasterKind,type ProcurementContext,type ProcurementRecord,type ProcurementView } from './procurementModel';

const pageSize=30;
const validId=(id:string)=>/^[A-Za-z0-9_-]{1,150}$/.test(id);
const source=(view:ProcurementView)=>view==='orders'?'purchaseOrders':view==='receipts'?'goodsReceipts':view==='payments'?'supplierPayments':'supplierInvoices';
function fresh(meta:{fromCache:boolean;hasPendingWrites:boolean}){if(meta.fromCache||meta.hasPendingWrites)throw new Error('يلزم اتصال بالخادم لعرض مستندات المشتريات الموثقة.');}
function productChoice(record:ProductRecord):Choice|null{return record.input.status==='active'&&record.input.itemType!=='service'?{id:record.id,name:record.input.name,secondary:[record.sku,record.input.barcode].filter(Boolean).join(' · '),unit:record.input.unit,referencePrice:record.input.purchasePrice}:null;}
function masterChoice(record:MasterRecord):Choice|null{return !record.incomplete&&record.values.status==='active'&&record.values.name?{id:record.id,name:record.values.name,secondary:record.values.code||''}:null;}
const nonNull=(value:Choice|null):value is Choice=>value!==null;
export type ReceiptReference={receipt:GoodsReceipt;reversal?:{number:string;reason:string;createdAt:Date}};
export type ProcurementApi={correctionById:(kind:CorrectionView,id:string)=>Promise<CorrectionRecord>;correctionPage:(kind:CorrectionView,invoiceId:string,after?:string)=>Promise<{records:CorrectionRecord[];nextId:string|null}>;paymentCorrection:(paymentId:string)=>Promise<CorrectionRecord|null>;receiptReference:(kind:'receipt'|'reversal',id:string)=>Promise<ReceiptReference>;context:()=>Promise<ProcurementContext>;list:(view:ProcurementView,after?:string)=>Promise<{records:ProcurementRecord[];nextId:string|null}>;byId:(view:ProcurementView,id:string)=>Promise<ProcurementRecord>;masterList:(kind:MasterKind,after?:string)=>Promise<{records:Choice[];nextId:string|null}>;masterSearch:(kind:MasterKind,term:string)=>Promise<{records:Choice[];limited:boolean}>;barcode:(value:string)=>Promise<Choice>;mutate:(body:CommandBody)=>Promise<Record<string,unknown>>;pending:()=>Promise<boolean>};
export function createProcurementRepository(db:Firestore,companyId:string,userId:string):ProcurementApi{
  if(!validId(companyId)||!validId(userId))throw new Error('نطاق الشركة غير صالح.');
  const base=['companies',companyId] as const;
  const access=async()=>{const member=await getDocFromServer(doc(db,...base,'members',userId));fresh(member.metadata);const data=member.data();if(!member.exists()||data?.status!=='active'||!['owner','admin'].includes(String(data.role)))throw new Error('المشتريات من صلاحيات المالك أو المدير فقط.');};
  const readContext=async()=>{await access();const snapshot=await getDocFromServer(doc(db,...base,'financeControl','config'));fresh(snapshot.metadata);const data=snapshot.data();const enabled=snapshot.exists()&&data?.mode==='server-v2'&&data?.procurementMvpEnabled===true;return{enabled,correctionsEnabled:enabled&&data?.procurementCorrectionsEnabled===true,pending:!!await inspectPendingFinanceRequest(companyId)};};
  const decode=async(view:ProcurementView,id:string,data:Record<string,unknown>)=>{if(view==='orders')return decodeOrder(id,companyId,data);if(view==='payments')return decodePayment(id,companyId,data);const state=await getDocFromServer(doc(db,...base,view==='receipts'?'goodsReceiptStates':'supplierInvoiceStates',id));fresh(state.metadata);if(!state.exists())throw new Error('حالة المستند غير موثقة.');return view==='receipts'?decodeReceipt(id,companyId,data,state.data()):decodeInvoice(id,companyId,data,state.data());};
  const exactCorrection=async(kind:CorrectionView,id:string,allowMissing=false):Promise<CorrectionRecord|null>=>{
    await access();if(!validId(id))throw new Error('معرّف المستند غير صالح.');
    const source=kind==='credits'?'supplierCredits':kind==='refunds'?'supplierRefunds':'supplierPaymentCorrections';
    const snap=await getDocFromServer(doc(db,...base,source,id));fresh(snap.metadata);
    if(!snap.exists()){if(allowMissing){await access();return null;}throw new Error('مستند التصحيح غير متاح.');}
    const data=snap.data(),record=decodeCorrection(kind,id,companyId,data);
    if(!observedLedgerDate(data.createdAt)||typeof data.createdBy!=='string'||!validId(data.createdBy)||typeof data.requestId!=='string'||!validId(data.requestId))throw new Error('مستند التصحيح غير موثق.');
    const invoice=await getDocFromServer(doc(db,...base,'supplierInvoices',record.invoiceId));fresh(invoice.metadata);const originalInvoice=invoice.data();
    if(!invoice.exists()||originalInvoice?.companyId!==companyId||originalInvoice.financeVersion!==2||originalInvoice.supplierId!==data.supplierId||originalInvoice.invoiceNumber!==data.invoiceNumber||originalInvoice.vendorInvoiceNumber!==data.vendorInvoiceNumber)throw new Error('رابط فاتورة المورد غير مطابق.');
    if(kind==='credits'&&data.requestId!==id)throw new Error('مرجع الإشعار الدائن غير مطابق.');
    if(kind==='refunds'&&decodeTender('supplierRefunds',id,data,companyId).verification!=='documented')throw new Error('استرداد المورد غير موثق.');
    if(kind==='paymentCorrections'){
      const payment=await getDocFromServer(doc(db,...base,'supplierPayments',id));fresh(payment.metadata);
      if(!payment.exists()||!verifiesPaymentCorrection(id,payment.data(),data,companyId))throw new Error('رابط قيد الدفعة الأصلية غير مطابق.');
    }
    await access();return record;
  };
  return{
    context:readContext,
    async correctionById(kind,id){const result=await exactCorrection(kind,id);if(!result)throw new Error('مستند التصحيح غير متاح.');return result;},
    async correctionPage(kind,invoiceId,after){await access();if(!validId(invoiceId)||(after&&!validId(after)))throw new Error('معرّف المستند غير صالح.');
      const source=kind==='credits'?'supplierCredits':kind==='refunds'?'supplierRefunds':'supplierPaymentCorrections';
      const snapshot=await getDocsFromServer(query(collection(db,...base,source),where('invoiceId','==',invoiceId),orderBy(documentId()),...(after?[startAfter(after)]:[]),limit(21)));fresh(snapshot.metadata);
      const docs=snapshot.docs.slice(0,20);const records=docs.map(d=>decodeCorrection(kind,d.id,companyId,d.data()));await access();return{records,nextId:snapshot.docs.length>20?docs[docs.length-1].id:null};},
    async paymentCorrection(paymentId){return exactCorrection('paymentCorrections',paymentId,true);},
    async receiptReference(kind,id){await access();if(!validId(id))throw new Error('معرّف المستند غير صالح.');
      let receiptId=id;let reversal:ReceiptReference['reversal'];let reversalData:Record<string,unknown>|undefined;
      if(kind==='reversal'){const snapshot=await getDocFromServer(doc(db,...base,'goodsReceiptReversals',id));fresh(snapshot.metadata);const data=snapshot.data();const createdAt=data?.createdAt?.toDate?.();
        if(!snapshot.exists()||data?.companyId!==companyId||data?.financeVersion!==2||typeof data.receiptId!=='string'||!validId(data.receiptId)||typeof data.reversalNumber!=='string'||typeof data.reason!=='string'||!(createdAt instanceof Date)||!Number.isFinite(createdAt.getTime()))throw new Error('مستند العكس غير متاح أو غير موثق.');
        receiptId=data.receiptId;reversal={number:data.reversalNumber,reason:data.reason,createdAt};reversalData=data;}
      const [snapshot,state]=await Promise.all([getDocFromServer(doc(db,...base,'goodsReceipts',receiptId)),getDocFromServer(doc(db,...base,'goodsReceiptStates',receiptId))]);fresh(snapshot.metadata);fresh(state.metadata);
      if(!snapshot.exists()||!state.exists())throw new Error('الاستلام غير متاح.');const receipt=decodeReceipt(receiptId,companyId,snapshot.data(),state.data());
      if(reversal&&(receipt.status!=='reversed'||receipt.reversalNumber!==reversal.number||state.data().reversalId!==id||reversalData?.supplierId!==receipt.supplierId||reversalData?.warehouseId!==receipt.warehouseId||reversalData?.orderId!==receipt.orderId||reversalData?.receiptNumber!==receipt.number))throw new Error('رابط مستند العكس غير متطابق.');
      await access();return {receipt,...(reversal?{reversal}:{})};},
    async list(view,after){await access();if(after&&!validId(after))throw new Error('صفحة السجل غير صالحة.');const snapshot=await getDocsFromServer(query(collection(db,...base,source(view)),orderBy(documentId()),...(after?[startAfter(after)]:[]),limit(pageSize+1)));fresh(snapshot.metadata);const docs=snapshot.docs.slice(0,pageSize);const records=await Promise.all(docs.map(entry=>decode(view,entry.id,entry.data())));await access();return{records,nextId:snapshot.docs.length>pageSize?docs[docs.length-1].id:null};},
    async byId(view,id){await access();if(!validId(id))throw new Error('معرّف المستند غير صالح.');const snapshot=await getDocFromServer(doc(db,...base,source(view),id));fresh(snapshot.metadata);if(!snapshot.exists())throw new Error('المستند غير متاح.');const result=await decode(view,id,snapshot.data());await access();return result;},
    async masterList(kind,after){await access();if(kind==='products'){const result=await productRepository().list(companyId,after,{requireLive:true,includeEditorNames:false});await access();return{...result,records:result.records.map(productChoice).filter(nonNull)};}const result=await masterDataRepository().list(companyId,kind,after,{requireLive:true,includeEditorNames:false});await access();return{...result,records:result.records.map(masterChoice).filter(nonNull)};},
    async masterSearch(kind,term){await access();if(kind==='products'){const result=await productRepository().searchDirect(companyId,term);await access();return{...result,records:result.records.map(productChoice).filter(nonNull)};}const result=await masterDataRepository().searchDirect(companyId,kind,term);await access();return{...result,records:result.records.map(masterChoice).filter(nonNull)};},
    async barcode(value){await access();const result=await productRepository().findByBarcode(companyId,value);if(result.kind!=='known')throw new Error(result.kind==='unknown'?'الباركود غير مرتبط بصنف مسجل. عرّف الصنف أولاً من قسم المنتجات.':'الباركود غير متاح أو متعارض. راجع تعريف الصنف.');const choice=productChoice(result.record);if(!choice)throw new Error('الصنف ليس منتج مخزون نشطاً.');await access();return choice;},
    async pending(){return !!await inspectPendingFinanceRequest(companyId);},
    async mutate(body){const ctx=await readContext();if(!ctx.enabled)throw new Error('وحدة المشتريات غير مفعّلة لهذه الشركة.');if(['supplierCredit','supplierRefund','supplierPaymentCorrection'].includes(body.kind)&&!ctx.correctionsEnabled)throw new Error('تصحيحات المشتريات غير مفعّلة.');if(ctx.pending)throw new FinanceCommandError('يوجد طلب سابق لم تُؤكد نتيجته. راجع نفس الطلب من شريط الاستعادة أولاً.',true);const requestId=doc(collection(db,...base,'financeCommands')).id;return executeFinanceCommand<Record<string,unknown>>({...body,companyId,requestId});},
  };
}
export function procurementRepository(companyId:string,userId:string){return createProcurementRepository(getFirebaseDb(),companyId,userId);}
