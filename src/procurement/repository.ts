import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { collection,doc,documentId,getDocFromServer,getDocsFromServer,limit,orderBy,query,startAfter } from '../sales/firestoreApi';
import { masterDataRepository } from '../masterData/repository';
import { productRepository,type ProductRecord } from '../products/repository';
import { executeFinanceCommand, inspectPendingFinanceRequest, FinanceCommandError } from '../finance/commandClient';
import type { MasterRecord } from '../masterData/repository';
import { decodeInvoice,decodeOrder,decodePayment,decodeReceipt,type Choice,type CommandBody,type MasterKind,type ProcurementContext,type ProcurementRecord,type ProcurementView } from './procurementModel';

const pageSize=30;
const validId=(id:string)=>/^[A-Za-z0-9_-]{1,150}$/.test(id);
const source=(view:ProcurementView)=>view==='orders'?'purchaseOrders':view==='receipts'?'goodsReceipts':view==='payments'?'supplierPayments':'supplierInvoices';
function fresh(meta:{fromCache:boolean;hasPendingWrites:boolean}){if(meta.fromCache||meta.hasPendingWrites)throw new Error('يلزم اتصال بالخادم لعرض مستندات المشتريات الموثقة.');}
function productChoice(record:ProductRecord):Choice|null{return record.input.status==='active'&&record.input.itemType!=='service'?{id:record.id,name:record.input.name,secondary:[record.sku,record.input.barcode].filter(Boolean).join(' · '),unit:record.input.unit,referencePrice:record.input.purchasePrice}:null;}
function masterChoice(record:MasterRecord):Choice|null{return !record.incomplete&&record.values.status==='active'&&record.values.name?{id:record.id,name:record.values.name,secondary:record.values.code||''}:null;}
const nonNull=(value:Choice|null):value is Choice=>value!==null;
export type ProcurementApi={context:()=>Promise<ProcurementContext>;list:(view:ProcurementView,after?:string)=>Promise<{records:ProcurementRecord[];nextId:string|null}>;byId:(view:ProcurementView,id:string)=>Promise<ProcurementRecord>;masterList:(kind:MasterKind,after?:string)=>Promise<{records:Choice[];nextId:string|null}>;masterSearch:(kind:MasterKind,term:string)=>Promise<{records:Choice[];limited:boolean}>;barcode:(value:string)=>Promise<Choice>;mutate:(body:CommandBody)=>Promise<Record<string,unknown>>;pending:()=>Promise<boolean>};
export function createProcurementRepository(db:Firestore,companyId:string,userId:string):ProcurementApi{
  if(!validId(companyId)||!validId(userId))throw new Error('نطاق الشركة غير صالح.');
  const base=['companies',companyId] as const;
  const access=async()=>{const member=await getDocFromServer(doc(db,...base,'members',userId));fresh(member.metadata);const data=member.data();if(!member.exists()||data?.status!=='active'||!['owner','admin'].includes(String(data.role)))throw new Error('المشتريات من صلاحيات المالك أو المدير فقط.');};
  const readContext=async()=>{await access();const snapshot=await getDocFromServer(doc(db,...base,'financeControl','config'));fresh(snapshot.metadata);const data=snapshot.data();const enabled=snapshot.exists()&&data?.mode==='server-v2'&&data?.procurementMvpEnabled===true;return{enabled,pending:!!await inspectPendingFinanceRequest(companyId)};};
  const decode=async(view:ProcurementView,id:string,data:Record<string,unknown>)=>{if(view==='orders')return decodeOrder(id,companyId,data);if(view==='payments')return decodePayment(id,companyId,data);const state=await getDocFromServer(doc(db,...base,view==='receipts'?'goodsReceiptStates':'supplierInvoiceStates',id));fresh(state.metadata);if(!state.exists())throw new Error('حالة المستند غير موثقة.');return view==='receipts'?decodeReceipt(id,companyId,data,state.data()):decodeInvoice(id,companyId,data,state.data());};
  return{
    context:readContext,
    async list(view,after){await access();if(after&&!validId(after))throw new Error('صفحة السجل غير صالحة.');const snapshot=await getDocsFromServer(query(collection(db,...base,source(view)),orderBy(documentId()),...(after?[startAfter(after)]:[]),limit(pageSize+1)));fresh(snapshot.metadata);const docs=snapshot.docs.slice(0,pageSize);const records=await Promise.all(docs.map(entry=>decode(view,entry.id,entry.data())));await access();return{records,nextId:snapshot.docs.length>pageSize?docs[docs.length-1].id:null};},
    async byId(view,id){await access();if(!validId(id))throw new Error('معرّف المستند غير صالح.');const snapshot=await getDocFromServer(doc(db,...base,source(view),id));fresh(snapshot.metadata);if(!snapshot.exists())throw new Error('المستند غير متاح.');const result=await decode(view,id,snapshot.data());await access();return result;},
    async masterList(kind,after){await access();if(kind==='products'){const result=await productRepository().list(companyId,after,{requireLive:true,includeEditorNames:false});await access();return{...result,records:result.records.map(productChoice).filter(nonNull)};}const result=await masterDataRepository().list(companyId,kind,after,{requireLive:true,includeEditorNames:false});await access();return{...result,records:result.records.map(masterChoice).filter(nonNull)};},
    async masterSearch(kind,term){await access();if(kind==='products'){const result=await productRepository().searchDirect(companyId,term);await access();return{...result,records:result.records.map(productChoice).filter(nonNull)};}const result=await masterDataRepository().searchDirect(companyId,kind,term);await access();return{...result,records:result.records.map(masterChoice).filter(nonNull)};},
    async barcode(value){await access();const result=await productRepository().findByBarcode(companyId,value);if(result.kind!=='known')throw new Error(result.kind==='unknown'?'الباركود غير مرتبط بصنف مسجل. عرّف الصنف أولاً من قسم المنتجات.':'الباركود غير متاح أو متعارض. راجع تعريف الصنف.');const choice=productChoice(result.record);if(!choice)throw new Error('الصنف ليس منتج مخزون نشطاً.');await access();return choice;},
    async pending(){return !!await inspectPendingFinanceRequest(companyId);},
    async mutate(body){const ctx=await readContext();if(!ctx.enabled)throw new Error('وحدة المشتريات غير مفعّلة لهذه الشركة.');if(ctx.pending)throw new FinanceCommandError('يوجد طلب سابق لم تُؤكد نتيجته. راجع نفس الطلب من شريط الاستعادة أولاً.',true);const requestId=doc(collection(db,...base,'financeCommands')).id;return executeFinanceCommand<Record<string,unknown>>({...body,companyId,requestId});},
  };
}
export function procurementRepository(companyId:string,userId:string){return createProcurementRepository(getFirebaseDb(),companyId,userId);}
