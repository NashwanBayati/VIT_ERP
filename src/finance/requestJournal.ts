// Web: use IndexedDB transaction serialization across tabs, not localStorage
// read/modify races. If persistence is unavailable, no money command is sent.
import {reserveRequest,validatePending,type FinancialRequest,type PendingFinanceRequest} from './requestJournalModel';

const DB_NAME='vit-finance-request-journal-v1', STORE='pending';
type Change<T> = (value:unknown)=>{result:T;replacement?:PendingFinanceRequest;remove?:boolean};

function transaction<T>(scope:string, change:Change<T>):Promise<T>{
  return new Promise((resolve,reject)=>{
    if(typeof indexedDB==='undefined'){reject(new Error('تعذر حفظ رقم الطلب بشكل آمن على هذا الجهاز.'));return;}
    const open=indexedDB.open(DB_NAME,1);
    open.onupgradeneeded=()=>{open.result.createObjectStore(STORE);};
    open.onerror=()=>reject(new Error('تعذر فتح سجل الطلبات المحلي.'));
    open.onblocked=()=>reject(new Error('سجل الطلبات مستخدم في تبويب آخر.'));
    open.onsuccess=()=>{
      const db=open.result, tx=db.transaction(STORE,'readwrite'), store=tx.objectStore(STORE);
      let result:T;let failure:unknown;
      const read=store.get(scope);
      read.onsuccess=()=>{
        try{
          const next=change(read.result);result=next.result;
          if(next.replacement)store.put(next.replacement,scope);
          if(next.remove)store.delete(scope);
        }catch(error){failure=error;tx.abort();}
      };
      tx.oncomplete=()=>{db.close();resolve(result);};
      tx.onabort=()=>{db.close();reject(failure??new Error('تعذر حفظ رقم الطلب محلياً.'));};
      tx.onerror=()=>{failure??=new Error('تعذر الوصول إلى سجل الطلبات.');};
    };
  });
}
export function reserveFinanceRequest(scope:string,command:FinancialRequest){return transaction(scope,value=>{
  const result=reserveRequest(scope,value,command,Date.now());
  return {result,...(!result.reused?{replacement:result.pending}:{})};
});}
export function readFinanceRequest(scope:string){return transaction(scope,value=>({result:value===undefined?null:validatePending(scope,value)}));}
export function clearFinanceRequest(scope:string,requestId:string){return transaction(scope,value=>{
  const pending=value===undefined?null:validatePending(scope,value);
  return {result:undefined,remove:pending?.command.requestId===requestId};
});}
