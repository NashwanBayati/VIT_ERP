import { amount, dateValue, docId, fail, plus, record, tender, text, type Tender } from './financePolicy';

type Base={companyId:string;requestId:string};
export type OrderInputLine={productId:string;quantity:number;unitPrice:number;discount:number};
export type ReceiptInputLine={lineId:string;quantity:number};
export type BillInputLine={receiptId:string;lineId:string;receiptRevision:number;quantity:number;unitPrice:number;discount:number};
type OrderInput={supplierId:string;warehouseId:string;orderDate:string;items:OrderInputLine[];note:string};
export type ProcurementCommand=Base&(
  | ({kind:'purchaseOrderCreate'}&OrderInput)
  | ({kind:'purchaseOrderUpdate';orderId:string;expectedRevision:number}&OrderInput)
  | {kind:'purchaseOrderApprove';orderId:string;expectedRevision:number}
  | {kind:'purchaseOrderCancel'|'purchaseOrderClose';orderId:string;expectedRevision:number;reason:string}
  | {kind:'purchaseReceipt';orderId:string;expectedRevision:number;receiptDate:string;items:ReceiptInputLine[];note:string}
  | {kind:'purchaseReceiptReverse';receiptId:string;expectedRevision:number;reason:string}
  | {kind:'supplierInvoice';supplierId:string;vendorInvoiceNumber:string;normalizedVendorNumber:string;invoiceDate:string;dueDate?:string;items:BillInputLine[];discount:number;note:string}
  | {kind:'supplierPayment';invoiceId:string;expectedRevision:number;method:Tender;amount:number;confirmedActual:true;note:string}
);
const kinds=new Set<string>(['purchaseOrderCreate','purchaseOrderUpdate','purchaseOrderApprove','purchaseOrderCancel','purchaseOrderClose','purchaseReceipt','purchaseReceiptReverse','supplierInvoice','supplierPayment']);
export function isProcurementCommand(raw:unknown):boolean {
  return !!raw&&typeof raw==='object'&&kinds.has(String((raw as Record<string,unknown>).kind));
}
const MAX_ROWS=25;
function array(value:unknown,label:string):unknown[] {
  if(!Array.isArray(value)||!value.length||value.length>MAX_ROWS)return fail(`${label}: اختر من 1 إلى ${MAX_ROWS} سطراً.`);
  return value;
}
function unique(values:string[],label:string){if(new Set(values).size!==values.length)fail(`${label}: يوجد سطر مكرر.`);}
export function todayBaghdad():string{
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Baghdad',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  return ['year','month','day'].map(x=>parts.find(p=>p.type===x)?.value??'').join('-');
}
function documentDate(value:unknown){const date=dateValue(value);if(date>todayBaghdad())return fail('تاريخ المستند لا يمكن أن يكون بعد اليوم.');return date;}
export function lineAmounts(quantity:number,unitPrice:number,discount:number){
  amount(quantity,'الكمية',true);amount(unitPrice,'سعر الوحدة');amount(discount,'خصم السطر');
  const gross=quantity*unitPrice;
  if(!Number.isSafeInteger(gross)||discount>gross)return fail('مبلغ أو خصم السطر غير صالح.');
  return {gross,discount,total:gross-discount};
}
export function summarizeLines(lines:readonly {gross:number;discount:number;total:number}[],invoiceDiscount=0){
  amount(invoiceDiscount,'خصم المستند');let subtotal=0,lineDiscount=0;
  for(const line of lines){if(!Number.isSafeInteger(line.gross)||!Number.isSafeInteger(line.discount)||!Number.isSafeInteger(line.total)||line.gross<0||line.discount<0||line.total<0||line.total!==line.gross-line.discount)return fail('إجماليات الأسطر غير صالحة.');subtotal=plus(subtotal,line.gross);lineDiscount=plus(lineDiscount,line.discount);}
  const discount=plus(lineDiscount,invoiceDiscount);if(discount>subtotal)return fail('الخصم أكبر من المجموع.');
  return {subtotal,lineDiscount,invoiceDiscount,discount,total:subtotal-discount};
}
export function normalizeVendorNumber(raw:unknown){
  const original=text(raw,'رقم فاتورة المورد',100,true);
  if(/[\p{C}]/u.test(original))return fail('رقم فاتورة المورد يحتوي رموزاً غير صالحة.');
  const normalized=original.normalize('NFKC').replace(/[٠-٩۰-۹]/g,d=>String(d.charCodeAt(0)>=0x6f0?d.charCodeAt(0)-0x6f0:d.charCodeAt(0)-0x660)).replace(/\s+/gu,' ').trim().toLowerCase();
  if(!normalized||normalized.length>150||/[\p{C}]/u.test(normalized))return fail('رقم فاتورة المورد غير صالح.');
  return {original,normalized};
}
function parseOrder(input:Record<string,unknown>):OrderInput{
  const items=array(input.items,'أصناف الأمر').map(raw=>{const row=record(raw,'الصنف');const item={productId:docId(row.productId,'الصنف'),quantity:amount(row.quantity,'الكمية',true),unitPrice:amount(row.unitPrice,'سعر الشراء المتوقع'),discount:amount(row.discount??0,'خصم السطر')};lineAmounts(item.quantity,item.unitPrice,item.discount);return item;});
  unique(items.map(x=>x.productId),'أصناف الأمر');
  return {supplierId:docId(input.supplierId,'المورد'),warehouseId:docId(input.warehouseId,'المخزن'),orderDate:documentDate(input.orderDate),items,note:text(input.note,'الملاحظة',500)};
}
export function parseProcurementCommand(raw:unknown):ProcurementCommand {
  const input=record(raw,'أمر المشتريات');const companyId=docId(input.companyId,'الشركة'),requestId=docId(input.requestId,'رقم الطلب');
  if(requestId.length<16)return fail('رقم الطلب غير صالح.');
  const base={companyId,requestId};
  const revision=()=>amount(input.expectedRevision,'إصدار السجل',true);
  const orderId=()=>docId(input.orderId,'أمر الشراء');
  switch(input.kind){
    case 'purchaseOrderCreate':return {...base,kind:input.kind,...parseOrder(input)};
    case 'purchaseOrderUpdate':return {...base,kind:input.kind,orderId:orderId(),expectedRevision:revision(),...parseOrder(input)};
    case 'purchaseOrderApprove':return {...base,kind:input.kind,orderId:orderId(),expectedRevision:revision()};
    case 'purchaseOrderCancel':case 'purchaseOrderClose':return {...base,kind:input.kind,orderId:orderId(),expectedRevision:revision(),reason:text(input.reason,'السبب',300,true)};
    case 'purchaseReceipt':{
      const items=array(input.items,'أصناف الاستلام').map(raw=>{const r=record(raw,'سطر الاستلام');return {lineId:docId(r.lineId,'سطر الأمر'),quantity:amount(r.quantity,'الكمية المستلمة',true)};});
      unique(items.map(x=>x.lineId),'أصناف الاستلام');return {...base,kind:input.kind,orderId:orderId(),expectedRevision:revision(),receiptDate:documentDate(input.receiptDate),items,note:text(input.note,'الملاحظة',500)};
    }
    case 'purchaseReceiptReverse':return {...base,kind:input.kind,receiptId:docId(input.receiptId,'الاستلام'),expectedRevision:revision(),reason:text(input.reason,'سبب عكس الاستلام',300,true)};
    case 'supplierInvoice':{
      const vendor=normalizeVendorNumber(input.vendorInvoiceNumber),invoiceDate=documentDate(input.invoiceDate),dueDate=input.dueDate===undefined?undefined:dateValue(input.dueDate);
      if(dueDate&&dueDate<invoiceDate)return fail('تاريخ الاستحقاق قبل تاريخ فاتورة المورد.');
      const items=array(input.items,'أصناف فاتورة المورد').map(raw=>{const r=record(raw,'سطر الفاتورة');const row={receiptId:docId(r.receiptId,'الاستلام'),lineId:docId(r.lineId,'سطر الاستلام'),receiptRevision:amount(r.receiptRevision,'إصدار الاستلام',true),quantity:amount(r.quantity,'الكمية المفوترة',true),unitPrice:amount(r.unitPrice,'السعر الفعلي'),discount:amount(r.discount??0,'خصم السطر')};lineAmounts(row.quantity,row.unitPrice,row.discount);return row;});
      unique(items.map(x=>JSON.stringify([x.receiptId,x.lineId])),'أسطر الفاتورة');
      for(const row of items)if(items.some(x=>x.receiptId===row.receiptId&&x.receiptRevision!==row.receiptRevision))return fail('إصدارات الاستلام غير متطابقة.');
      const discount=amount(input.discount??0,'خصم الفاتورة');summarizeLines(items.map(row=>lineAmounts(row.quantity,row.unitPrice,row.discount)),discount);
      return {...base,kind:input.kind,supplierId:docId(input.supplierId,'المورد'),vendorInvoiceNumber:vendor.original,normalizedVendorNumber:vendor.normalized,invoiceDate,...(dueDate?{dueDate}:{}),items,discount,note:text(input.note,'الملاحظة',500)};
    }
    case 'supplierPayment':
      if(input.confirmedActual!==true)return fail('أكد أن الدفعة تمت فعلياً للمورد. التطبيق لا يحوّل الأموال.');
      return {...base,kind:input.kind,invoiceId:docId(input.invoiceId,'فاتورة المورد'),expectedRevision:revision(),method:tender(input.method),amount:amount(input.amount,'المبلغ المدفوع فعلياً',true),confirmedActual:true,note:text(input.note,'مرجع الدفعة أو الملاحظة',500)};
    default:return fail('أمر المشتريات غير مدعوم. لا يمكن تعديل أو حذف المستندات المرحلة.');
  }
}
export function canExecuteProcurement(member:Record<string,unknown>|undefined){return member?.status==='active'&&(member.role==='owner'||member.role==='admin');}
