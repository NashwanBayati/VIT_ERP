import { HttpsError } from 'firebase-functions/v2/https';

export type Tender = 'cash' | 'transfer';
export type RefundStatus = 'not_required' | 'pending' | 'partial' | 'completed';
type Obj = Record<string, unknown>;
export type SaleLine = {productId:string; warehouseId:string; quantity:number; unitPrice?:number; discount:number};
type Base = {companyId:string; requestId:string};
export type FinanceCommand = Base & (
  {kind:'sale'; warehouseId:string; customerId?:string; items:SaleLine[]; discount:number; paidAmount:number; paymentMethod:Tender|'debt'; invoiceDate:string; dueDate?:string; note:string; stockOverrideReason?:string}
  | {kind:'collect'; saleId:string; amount:number; method:Tender}
  | {kind:'return'; saleId:string; reason:string}
  | {kind:'refund'; saleId:string; amount:number; method:Tender; reason:string}
  | {kind:'stock'; warehouseId:string; productId:string; quantity:number}
  | {kind:'transferStock'; fromWarehouseId:string; toWarehouseId:string; items:{productId:string;quantity:number}[]; reason:string}
  | {kind:'countStock'; warehouseId:string; productId:string; expectedQuantity:number; expectedVersion:string; countedQuantity:number; reason:string}
  | {kind:'dueDate'; saleId:string; dueDate:string|null}
);

export const fail = (message:string):never => {throw new HttpsError('invalid-argument', message);};
export const conflict = (message:string):never => {throw new HttpsError('failed-precondition', message);};
export function record(value:unknown, label:string):Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(label + ': قيمة غير صالحة.');
  return value as Obj;
}
export function docId(value:unknown, label:string):string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,150}$/.test(value) || /^__.*__$/.test(value)) return fail(label + ': رمز غير صالح.');
  return value;
}
export function amount(value:unknown, label:string, positive=false):number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (positive ? 1 : 0)) return fail(label + ': أدخل عدداً صحيحاً صالحاً.');
  return value;
}
export function plus(a:number,b:number):number {
  const result = a+b;
  if (!Number.isSafeInteger(result)) return conflict('تجاوز المبلغ أو الكمية الحد المسموح.');
  return result;
}
export function text(value:unknown,label:string,max:number,required=false):string {
  if (value === undefined && !required) return '';
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) return fail(label + ': نص غير صالح.');
  return value.trim();
}
export function dateValue(value:unknown):string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return fail('التاريخ غير صالح.');
  const d = new Date(value+'T09:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0,10)!==value || value<'1900-01-01' || value>'2100-12-31') return fail('التاريخ غير صالح.');
  return value;
}
export function tender(value:unknown):Tender {
  if (value !== 'cash' && value !== 'transfer') return fail('اختر طريقة الدفع: نقداً أو تحويل.');
  return value;
}
export function parseFinanceCommand(raw:unknown):FinanceCommand {
  const input=record(raw,'الأمر');
  const companyId=docId(input.companyId,'الشركة');
  const requestId=docId(input.requestId,'رقم الطلب');
  if (requestId.length<16) return fail('رقم الطلب غير صالح.');
  const base={companyId,requestId};
  if(input.kind==='sale'){
    const warehouseId=docId(input.warehouseId,'المخزن');
    if(!Array.isArray(input.items)||!input.items.length||input.items.length>50) return fail('عدد الأصناف يجب أن يكون من 1 إلى 50.');
    const items:SaleLine[]=input.items.map(value=>{
      const row=record(value,'الصنف');
      return {productId:docId(row.productId,'الصنف'),warehouseId:row.warehouseId===undefined?warehouseId:docId(row.warehouseId,'المخزن'),
        quantity:amount(row.quantity,'الكمية',true),...(row.unitPrice===undefined?{}:{unitPrice:amount(row.unitPrice,'سعر البيع')}),discount:amount(row.discount??0,'خصم الصنف')};
    });
    if(new Set(items.map(x=>JSON.stringify([x.productId,x.warehouseId]))).size!==items.length) return fail('الصنف مكرر في نفس المخزن.');
    const paymentMethod=input.paymentMethod==='debt'?'debt':tender(input.paymentMethod);
    const paidAmount=amount(input.paidAmount,'المبلغ المدفوع');
    if(paymentMethod==='debt' && paidAmount!==0) return fail('الدين الكامل لا يتضمن دفعة.');
    const invoiceDate=dateValue(input.invoiceDate);
    const dueDate=input.dueDate===undefined?undefined:dateValue(input.dueDate);
    if(dueDate && dueDate<invoiceDate) return fail('تاريخ الاستحقاق قبل تاريخ الفاتورة.');
    const note=text(input.note,'الملاحظة',500);
    const stockOverrideReason=input.stockOverrideReason===undefined?undefined:text(input.stockOverrideReason,'سبب تجاوز المخزون',300,true);
    return {...base,kind:'sale',warehouseId,...(input.customerId===undefined?{}:{customerId:docId(input.customerId,'العميل')}),items,discount:amount(input.discount,'خصم الفاتورة'),paidAmount,paymentMethod,invoiceDate,...(dueDate?{dueDate}:{}),note,...(stockOverrideReason?{stockOverrideReason}:{})};
  }
  if(input.kind==='stock') return {...base,kind:'stock',warehouseId:docId(input.warehouseId,'المخزن'),productId:docId(input.productId,'الصنف'),quantity:amount(input.quantity,'الكمية',true)};
  if(input.kind==='transferStock') {
    const fromWarehouseId=docId(input.fromWarehouseId,'المخزن المصدر'),toWarehouseId=docId(input.toWarehouseId,'المخزن المستلم');
    if(fromWarehouseId===toWarehouseId)return fail('اختر مخزنين مختلفين.');
    if(!Array.isArray(input.items)||!input.items.length||input.items.length>50)return fail('عدد الأصناف يجب أن يكون من 1 إلى 50.');
    const totals=new Map<string,number>();
    for(const entry of input.items){const row=record(entry,'الصنف'),productId=docId(row.productId,'الصنف');totals.set(productId,plus(totals.get(productId)??0,amount(row.quantity,'الكمية',true)));}
    const items=[...totals].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([productId,quantity])=>({productId,quantity}));
    return {...base,kind:'transferStock',fromWarehouseId,toWarehouseId,items,reason:text(input.reason,'سبب التحويل',300,true)};
  }
  if(input.kind==='countStock'){
    const expectedQuantity=input.expectedQuantity;
    if(typeof expectedQuantity!=='number'||!Number.isSafeInteger(expectedQuantity))return fail('الرصيد المرجعي غير صالح.');
    const expectedVersion=input.expectedVersion;
    if(typeof expectedVersion!=='string'||! /^(missing|[0-9]{1,15}:[0-9]{1,9})$/.test(expectedVersion))return fail('نسخة الرصيد غير صالحة.');
    return {...base,kind:'countStock',warehouseId:docId(input.warehouseId,'المخزن'),productId:docId(input.productId,'الصنف'),expectedQuantity,expectedVersion,countedQuantity:amount(input.countedQuantity,'الكمية الفعلية'),reason:text(input.reason,'سبب الجرد',300,true)};
  }
  const saleId=docId(input.saleId,'الفاتورة');
  switch(input.kind){
    case 'collect':return {...base,kind:'collect',saleId,amount:amount(input.amount,'الدفعة',true),method:tender(input.method)};
    case 'refund':return {...base,kind:'refund',saleId,amount:amount(input.amount,'رد المبلغ',true),method:tender(input.method),reason:text(input.reason,'سبب الرد',300,true)};
    case 'return':return {...base,kind:'return',saleId,reason:text(input.reason,'سبب الإرجاع',300,true)};
    case 'dueDate':return {...base,kind:'dueDate',saleId,dueDate:input.dueDate===null?null:dateValue(input.dueDate)};
    default:return fail('الأمر غير معروف.');
  }
}
export function canExecuteFinance(member:Obj|undefined,kind:FinanceCommand['kind']):boolean {
  if(!member || member.status!=='active'||!['owner','admin','sales','warehouse','accounting'].includes(String(member.role))) return false;
  if(member.role==='owner'||member.role==='admin') return true;
  if(kind==='return'||kind==='refund'||kind==='transferStock'||kind==='countStock') return false;
  const permission=kind==='stock'?'inventory':'sales';
  if(member.permissions && typeof member.permissions==='object' && !Array.isArray(member.permissions)){
    const p=member.permissions as Obj;
    return p[permission]===true || (permission==='inventory' && p.warehouses===true);
  }
  return member.role==='sales' || (permission==='inventory' && member.role==='warehouse')
    || (permission==='sales' && member.role==='accounting');
}
export function isAmount(value:unknown):value is number {return typeof value==='number' && Number.isSafeInteger(value) && value>=0;}
export function saleBalance(data:Obj){const {total,paidAmount,remainingAmount}=data;if(!isAmount(total)||!isAmount(paidAmount)||!isAmount(remainingAmount)||plus(paidAmount,remainingAmount)!==total)return conflict('بيانات الفاتورة المالية غير متطابقة؛ تحتاج مراجعة.');return {total,paidAmount,remainingAmount};}
export function returnAmounts(data:Obj){const b=saleBalance(data);return {total:b.total,receivableCancelled:b.remainingAmount,refundDue:b.paidAmount,refundedAmount:0,refundStatus:refundStatus(b.paidAmount,0)};}
export function refundStatus(due:number,refunded:number):RefundStatus {
  if(!isAmount(due)||!isAmount(refunded)||refunded>due)return conflict('رصيد رد المبلغ غير صالح.');
  return due===0?'not_required':refunded===0?'pending':refunded===due?'completed':'partial';
}
export function ensureCreditLimit(limit:unknown,outstanding:number,additional:number):void{
  if(limit===undefined||limit===null||limit==='')return; // unset: no configured ceiling
  if(!isAmount(limit)) return conflict('الحد الائتماني غير صالح؛ راجع بيانات العميل.');
  if(additional>0 && plus(outstanding,additional)>limit)return conflict('البيع يتجاوز الحد الائتماني للعميل.');
}
