export type FinancialRequest = {companyId:string;requestId:string;kind:string;[key:string]:unknown};
export type PendingFinanceRequest = {scope:string;command:FinancialRequest;createdAt:number};
export function safeFinanceScope(projectId:string,companyId:string,uid:string) {
  const values=[projectId,companyId,uid];
  if(values.some(value=>! /^[A-Za-z0-9_-]{1,150}$/.test(value)))throw new Error('Invalid finance request scope');
  return values.join('/');
}

function canonical(value:unknown):unknown {
  if(Array.isArray(value))return value.map(canonical);
  if(value!==null&&typeof value==='object')return Object.fromEntries(
    Object.keys(value).sort().filter(key=>(value as Record<string,unknown>)[key]!==undefined)
      .map(key=>[key,canonical((value as Record<string,unknown>)[key])]),
  );
  return value;
}
export function requestContent(command:FinancialRequest):string {
  const {requestId: _id,...payload}=command;
  return JSON.stringify(canonical(payload));
}
export function validatePending(scope:string,raw:unknown):PendingFinanceRequest {
  if(!raw||typeof raw!=='object')throw new Error('Invalid request journal');
  const pending=raw as PendingFinanceRequest;
  if(pending.scope!==scope||!pending.command||pending.command.companyId!==scope.split('/')[1]||
    typeof pending.command.kind!=='string'||typeof pending.command.requestId!=='string'||
    !/^[A-Za-z0-9_-]{16,150}$/.test(pending.command.requestId)||!Number.isFinite(pending.createdAt))throw new Error('Invalid request journal');
  return pending;
}
export function reserveRequest(scope:string,existing:unknown,candidate:FinancialRequest,now:number) {
  if(existing!==undefined&&existing!==null){
    const pending=validatePending(scope,existing);
    if(requestContent(pending.command)!==requestContent(candidate)) {
      throw new Error('يوجد طلب مالي سابق لم تُؤكَّد نتيجته. راجع الطلب السابق قبل تنفيذ عملية جديدة.');
    }
    return {pending,reused:true};
  }
  const pending=validatePending(scope,{scope,command:JSON.parse(JSON.stringify(candidate)),createdAt:now});
  return {pending,reused:false};
}
