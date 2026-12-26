// Native: app-private file, one serialized writer per app runtime. Store the
// exact command before network dispatch; a corrupt/failed store fails closed.
import * as FileSystem from 'expo-file-system/legacy';
import {reserveRequest,validatePending,type FinancialRequest} from './requestJournalModel';
let tail:Promise<unknown>=Promise.resolve();
function exclusive<T>(fn:()=>Promise<T>):Promise<T>{
  const next=tail.then(fn,fn); tail=next.catch(()=>undefined);return next;
}
function path(scope:string){
  if(!FileSystem.documentDirectory||!scope.split('/').every(part=>/^[A-Za-z0-9_-]{1,150}$/.test(part)))throw new Error('تعذر حفظ سجل الطلبات.');
  return FileSystem.documentDirectory+'vit-finance-requests/'+scope+'/pending.json';
}
async function read(scope:string){
  const uri=path(scope), info=await FileSystem.getInfoAsync(uri);
  return info.exists?validatePending(scope,JSON.parse(await FileSystem.readAsStringAsync(uri))):null;
}
export function reserveFinanceRequest(scope:string,command:FinancialRequest){return exclusive(async()=>{
  const existing=await read(scope),result=reserveRequest(scope,existing,command,Date.now());
  if(!result.reused){
    const uri=path(scope), directory=uri.slice(0,uri.lastIndexOf('/')+1);
    await FileSystem.makeDirectoryAsync(directory,{intermediates:true});
    const temporary=uri+'.tmp';
    await FileSystem.writeAsStringAsync(temporary,JSON.stringify(result.pending));
    await FileSystem.moveAsync({from:temporary,to:uri});
  }
  return result;
});}
export function readFinanceRequest(scope:string){return exclusive(()=>read(scope));}
export function clearFinanceRequest(scope:string,requestId:string){return exclusive(async()=>{
  const record=await read(scope);
  if(record?.command.requestId===requestId)await FileSystem.deleteAsync(path(scope));
});}
