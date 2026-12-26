import {createHash} from 'node:crypto';
import {FieldValue,type Firestore,type Transaction,type DocumentReference,type DocumentSnapshot} from 'firebase-admin/firestore';
import {HttpsError,onCall} from 'firebase-functions/v2/https';
import {canExecuteFinance,conflict,docId,plus,record,text,type FinanceCommand} from './financePolicy';
type Operation=Extract<FinanceCommand,{kind:'transferStock'|'countStock'}>;
const now=()=>FieldValue.serverTimestamp();
function activeName(snapshot:DocumentSnapshot, label:string,stockItem=false):string {
  const data=snapshot.data();
  if(!data||data.status!=='active')return conflict(label+' غير متاح.');
  if(stockItem&&(data.itemType==='service'||(typeof data.unit==='string'&&data.unit.trim()==='خدمة')||(data.itemType!==undefined&&data.itemType!=='product')))return conflict('الصنف ليس منتجاً مخزونياً.');
  return text(data.name,label,120,true);
}
function stockRef(company:DocumentReference,warehouseId:string,productId:string){return company.collection('warehouseStock').doc(warehouseId+'_'+productId);}
function readStock(snapshot:DocumentSnapshot,warehouseId:string,productId:string){
  if(!snapshot.exists)return {quantity:0,version:'missing'};
  const d=snapshot.data(),stamp=snapshot.updateTime;
  if(!d||d.warehouseId!==warehouseId||d.productId!==productId||!Number.isSafeInteger(d.quantity)||!stamp)return conflict('رصيد المخزون غير صالح أو متضارب.');
  return {quantity:d.quantity as number,version:`${stamp.seconds}:${stamp.nanoseconds}`};
}
function movementId(requestId:string,productId:string,warehouseId:string){return createHash('sha256').update(JSON.stringify(['stockOperation',requestId,productId,warehouseId])).digest('hex');}
function writeStock(tx:Transaction,company:DocumentReference,uid:string,c:Operation,warehouseId:string,productId:string,beforeQuantity:number,afterQuantity:number,type:'transfer_in'|'transfer_out'|'count_adjustment'){
  const quantity=plus(afterQuantity,-beforeQuantity);
  if(quantity===0)return;
  tx.set(stockRef(company,warehouseId,productId),{warehouseId,productId,quantity:afterQuantity,updatedAt:now()});
  tx.create(company.collection('inventoryMovements').doc(movementId(c.requestId,productId,warehouseId)),{
    warehouseId,productId,type,quantity,beforeQuantity,afterQuantity,referenceType:c.kind==='transferStock'?'transfer':'count',referenceId:c.requestId,requestId:c.requestId,note:c.reason,createdBy:uid,createdAt:now(),
  });
}
export async function postStockOperation(tx:Transaction,company:DocumentReference,uid:string,c:Operation){
  const operationRef=company.collection('stockOperations').doc(c.requestId);
  if((await tx.get(operationRef)).exists)return conflict('رقم مستند المخزون مستخدم بالفعل.');
  const base={companyId:c.companyId,requestId:c.requestId,createdBy:uid,createdAt:now(),reason:c.reason,status:'posted',financeVersion:2};
  if(c.kind==='transferStock'){
    const [source,destination,...products]=await Promise.all([
      tx.get(company.collection('warehouses').doc(c.fromWarehouseId)),tx.get(company.collection('warehouses').doc(c.toWarehouseId)),
      ...c.items.map(item=>tx.get(company.collection('products').doc(item.productId))),
    ]);
    const fromWarehouseName=activeName(source,'المخزن المصدر'),toWarehouseName=activeName(destination,'المخزن المستلم');
    const refs=c.items.flatMap(item=>[stockRef(company,c.fromWarehouseId,item.productId),stockRef(company,c.toWarehouseId,item.productId)]);
    if(new Set(refs.map(ref=>ref.path)).size!==refs.length)return conflict('رموز المخزون متضاربة.');
    const stocks=await Promise.all(refs.map(ref=>tx.get(ref)));
    const items=c.items.map((item,i)=>{
      const productName=activeName(products[i],'الصنف',true);
      const fromBefore=readStock(stocks[2*i],c.fromWarehouseId,item.productId).quantity,toBefore=readStock(stocks[2*i+1],c.toWarehouseId,item.productId).quantity;
      if(fromBefore<item.quantity||toBefore<0)return conflict('رصيد غير كافٍ أو سالب: '+productName);
      return {...item,productName,fromBefore,toBefore,fromAfter:plus(fromBefore,-item.quantity),toAfter:plus(toBefore,item.quantity)};
    });
    for(const item of items){writeStock(tx,company,uid,c,c.fromWarehouseId,item.productId,item.fromBefore,item.fromAfter,'transfer_out');writeStock(tx,company,uid,c,c.toWarehouseId,item.productId,item.toBefore,item.toAfter,'transfer_in');}
    tx.create(operationRef,{...base,type:'transfer',fromWarehouseId:c.fromWarehouseId,toWarehouseId:c.toWarehouseId,fromWarehouseName,toWarehouseName,items});
    return {operationId:operationRef.id,type:'transfer',items};
  }
  const [wh,product,stock]=await Promise.all([tx.get(company.collection('warehouses').doc(c.warehouseId)),tx.get(company.collection('products').doc(c.productId)),tx.get(stockRef(company,c.warehouseId,c.productId))]);
  const warehouseName=activeName(wh,'المخزن'),productName=activeName(product,'الصنف',true);
  const before=readStock(stock,c.warehouseId,c.productId);
  if(before.quantity!==c.expectedQuantity||before.version!==c.expectedVersion)return conflict('تغير رصيد المخزون منذ الجرد. حدّث الرصيد وأعد المراجعة.');
  const delta=plus(c.countedQuantity,-before.quantity);
  writeStock(tx,company,uid,c,c.warehouseId,c.productId,before.quantity,c.countedQuantity,'count_adjustment');
  tx.create(operationRef,{...base,type:'count',warehouseId:c.warehouseId,warehouseName,productId:c.productId,productName,beforeQuantity:before.quantity,afterQuantity:c.countedQuantity,delta,observedVersion:before.version});
  return {operationId:operationRef.id,type:'count',beforeQuantity:before.quantity,afterQuantity:c.countedQuantity,delta};
}
// Authoritative updateTime is used rather than a local timestamp or quantity
// alone: a quantity may change and return to the same value before confirmation.
// This read-only transaction creates neither a request nor an inventory record.
export async function readStockOperationSnapshot(db:Firestore,uid:string,raw:unknown){
  const input=record(raw,'طلب الرصيد'),companyId=docId(input.companyId,'الشركة'),warehouseId=docId(input.warehouseId,'المخزن'),productId=docId(input.productId,'الصنف');
  const company=db.collection('companies').doc(companyId);
  return db.runTransaction(async tx=>{
    const [member,config,shop,wh,product,stock]=await Promise.all([tx.get(company.collection('members').doc(uid)),tx.get(company.collection('financeControl').doc('config')),tx.get(company),tx.get(company.collection('warehouses').doc(warehouseId)),tx.get(company.collection('products').doc(productId)),tx.get(stockRef(company,warehouseId,productId))]);
    if(!canExecuteFinance(member.data(),'countStock'))throw new HttpsError('permission-denied','لا تملك صلاحية هذا الإجراء.');
    if(shop.data()?.status!=='active'||config.data()?.mode!=='server-v2')return conflict('عمليات المخزون الآمنة غير مفعلة لهذه الشركة.');
    const warehouseName=activeName(wh,'المخزن'),productName=activeName(product,'الصنف',true);
    return {warehouseId,productId,warehouseName,productName,...readStock(stock,warehouseId,productId)};
  },{readOnly:true});
}
export function makeStockSnapshotCallable(db:Firestore){return onCall({minInstances:0,maxInstances:3},async request=>{
  if(!request.auth)throw new HttpsError('unauthenticated','تسجيل الدخول مطلوب.');
  return readStockOperationSnapshot(db,request.auth.uid,request.data);
});}
