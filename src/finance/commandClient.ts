import { getFirebaseAuth } from '../firebase';
import {reserveFinanceRequest,readFinanceRequest,clearFinanceRequest} from './requestJournal';
import {safeFinanceScope,type FinancialRequest} from './requestJournalModel';

export type Tender = 'cash' | 'transfer';
export type FinanceMode = 'legacy' | 'server-v2';
export type CreditNoteSummary = {
  id: string; saleId: string; invoiceNumber: string; creditNumber: string;
  total: number; receivableCancelled: number; refundDue: number; refundedAmount: number;
  refundStatus: 'not_required' | 'pending' | 'partial' | 'completed'; createdAt?: Date;
};
export type FinanceEvent = { amount: number; method: Tender | 'unknown'; createdAt: Date };
export type FinanceEvents = { payments: FinanceEvent[]; refunds: FinanceEvent[]; activatedAt?: Date };

export class FinanceCommandError extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

function sessionScope(companyId:string) {
  const projectId=process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID??'';
  if(!/^[a-z][a-z0-9-]{4,60}$/.test(projectId))throw new FinanceCommandError('إعداد خادم المعاملات غير متاح.');
  const user=getFirebaseAuth().currentUser;
  if(!user)throw new FinanceCommandError('سجّل الدخول أولاً.');
  return {projectId,user,scope:safeFinanceScope(projectId,companyId,user.uid)};
}

export async function inspectPendingFinanceRequest(companyId:string) {
  return readFinanceRequest(sessionScope(companyId).scope);
}
export async function acknowledgeFinanceRequest(companyId:string,requestId:string) {
  await clearFinanceRequest(sessionScope(companyId).scope,requestId);
}

// Direct HTTPS callable protocol; the Firebase platform verifies the ID
// token. A private local journal stores one pending request per account and
// company before the first send. Requests are never automatically replayed.
async function send<T>(command:Record<string,unknown>,projectId:string,uid:string,endpoint='financialCommand'):Promise<T>{
  const user=getFirebaseAuth().currentUser;
  if(!user||user.uid!==uid)throw new FinanceCommandError('تغيّر الحساب. سجّل الدخول بنفس الحساب لمراجعة الطلب.',true);
  const token=await user.getIdToken();
  let response:Response;
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),45_000);
  let envelope:{result?:T;error?:{status?:string;message?:string}};
  try {
    response=await fetch(`https://us-central1-${projectId}.cloudfunctions.net/${endpoint}`,{
      method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:JSON.stringify({data:command}),signal:controller.signal,
    });
    try{envelope=await response.json();}catch{throw new FinanceCommandError('لم يتم تأكيد الرد من الخادم. أعد المحاولة بنفس رقم الطلب.',true);}
  } catch {
    throw new FinanceCommandError('لم نتمكن من تأكيد النتيجة من الخادم. أعد المحاولة بنفس الطلب؛ لا تنشئ طلباً جديداً.',true);
  } finally {clearTimeout(timeout);}
  if(envelope.error||!response.ok){
    const status=envelope.error?.status;
    const uncertain=response.status>=500||!status||['UNKNOWN','INTERNAL','DEADLINE_EXCEEDED','UNAVAILABLE','ALREADY_EXISTS'].includes(status);
    throw new FinanceCommandError(uncertain?'لم يتم تأكيد نتيجة الطلب. أعد المحاولة بنفس رقم الطلب.':(envelope.error?.message??'رفض الخادم المعاملة.'),uncertain);
  }
  if(envelope.result===undefined)throw new FinanceCommandError('الرد غير مكتمل؛ أعد المحاولة بنفس الطلب.',true);
  return envelope.result;
}
export async function executeFinanceCommand<T>(command:FinancialRequest):Promise<T>{
  if(!/^[A-Za-z0-9_-]{16,150}$/.test(command.requestId))throw new FinanceCommandError('رقم الطلب غير صالح.');
  const session=sessionScope(command.companyId);
  let reservation;
  try{reservation=await reserveFinanceRequest(session.scope,command);}catch(error){
    throw new FinanceCommandError(error instanceof Error?error.message:'لم يتم حفظ رقم الطلب محلياً.');
  }
  try{
    const result=await send<T>(reservation.pending.command,session.projectId,session.user.uid);
    // Sale callers acknowledge only after reading the committed invoice.
    if(command.kind!=='sale')await clearFinanceRequest(session.scope,reservation.pending.command.requestId);
    return result;
  }catch(error){
    // A definitive first-attempt refusal made no mutation. A prior uncertain
    // attempt cannot be discarded based on a later permission or other error.
    if(!reservation.reused&&error instanceof FinanceCommandError&&!error.uncertain){
      await clearFinanceRequest(session.scope,reservation.pending.command.requestId);
    }
    throw error;
  }
}

// Explicit user-triggered recovery uses the same durable payload and ID. Never
// replay after mount/reconnect. The caller must display confirmation and refresh.
export async function resumePendingFinanceRequest(companyId:string):Promise<Record<string,unknown>>{
  const session=sessionScope(companyId),pending=await readFinanceRequest(session.scope);
  if(!pending)throw new FinanceCommandError('لا يوجد طلب سابق للمراجعة.');
  const result=await send<Record<string,unknown>>(pending.command,session.projectId,session.user.uid);
  await clearFinanceRequest(session.scope,pending.command.requestId);
  return result;
}

// A stock observation is a read-only server snapshot; no journal reservation.
export type StockObservation={warehouseId:string;productId:string;warehouseName:string;productName:string;quantity:number;version:string};
export async function observeStock(companyId:string,warehouseId:string,productId:string):Promise<StockObservation>{
  const session=sessionScope(companyId);
  return send<StockObservation>({companyId,warehouseId,productId},session.projectId,session.user.uid,'stockOperationSnapshot');
}
