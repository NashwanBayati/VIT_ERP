import {getFirebaseDb} from '../firebase';
import {collection,doc,getDocFromServer,getDocsFromServer,limit,orderBy,query,startAfter,documentId,Timestamp} from '../sales/firestoreApi';
import {executeFinanceCommand,observeStock} from '../finance/commandClient';
export type StockOperationRecord={id:string;type:'transfer'|'count';reason:string;createdBy:string;createdAt?:Date;fromWarehouseName?:string;toWarehouseName?:string;warehouseName?:string;productName?:string;beforeQuantity?:number;afterQuantity?:number;delta?:number;items?:{productName:string;quantity:number;fromBefore:number;fromAfter:number;toBefore:number;toAfter:number}[]};
function decode(id:string,data:Record<string,unknown>):StockOperationRecord {
  if(data.type!=='transfer'&&data.type!=='count')throw new Error('مستند مخزون غير معروف.');
  return {...data,id,createdAt:data.createdAt instanceof Timestamp ? data.createdAt.toDate():undefined} as StockOperationRecord;
}
function base(companyId:string){return collection(getFirebaseDb(),'companies',companyId,'stockOperations');}
export async function loadStockOperations(companyId:string,after?:string){
  const source=base(companyId);
  const page=await getDocsFromServer(query(source,orderBy(documentId()),...(after?[startAfter(after)]:[]),limit(51)));
  if(page.metadata.fromCache||page.metadata.hasPendingWrites)throw new Error('تعذر تأكيد سجلات المخزون من الخادم.');
  return {records:page.docs.slice(0,50).map(row=>decode(row.id,row.data())),next:page.size>50?page.docs[49].id:undefined};
}
export async function getStockOperation(companyId:string,id:string){
  if(!/^[A-Za-z0-9_-]{16,150}$/.test(id))throw new Error('رقم المستند غير صالح.');
  const row=await getDocFromServer(doc(base(companyId),id));
  if(!row.exists()||row.metadata.fromCache||row.metadata.hasPendingWrites)throw new Error('لا يوجد مستند مؤكد بهذا الرقم.');
  return decode(row.id,row.data());
}
export {observeStock};
export function submitStockOperation(companyId:string,requestId:string,command:{kind:'transferStock';fromWarehouseId:string;toWarehouseId:string;items:{productId:string;quantity:number}[];reason:string}|{kind:'countStock';warehouseId:string;productId:string;expectedQuantity:number;expectedVersion:string;countedQuantity:number;reason:string}){
  return executeFinanceCommand<{operationId:string} >({...command,companyId,requestId});
}
