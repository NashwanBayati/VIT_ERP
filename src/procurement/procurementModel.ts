// Client-side read projection and form validation only. Financial calculations
// and posting remain authoritative in the authenticated server command handler.
export type ProcurementView='orders'|'receipts'|'invoices'|'payables'|'payments';
export type MasterKind='suppliers'|'warehouses'|'products';
export type Choice={id:string;name:string;secondary?:string;unit?:string;referencePrice?:string};
export type OrderLine={lineId:string;productId:string;productName:string;sku:string;unit:string;quantity:number;receivedQty:number;unitPrice:number;discount:number;gross:number;total:number};
export type ReceiptLine={lineId:string;productId:string;productName:string;sku:string;unit:string;quantity:number;expectedUnitPrice:number;billedQty:number;returnedQty:number};
export type BillLine={receiptId:string;receiptNumber:string;lineId:string;productId:string;productName:string;unit:string;quantity:number;unitPrice:number;discount:number;gross:number;total:number;creditCap:number;creditedQty:number;creditedAmount:number;returnedQty:number};
type Common={id:string;companyId:string;number:string;supplierId:string;supplierName:string;date:string;createdAt:Date|null;note:string};
export type PurchaseOrder=Common&{kind:'order';warehouseId:string;warehouseName:string;status:'draft'|'approved'|'partially_received'|'received'|'closed'|'cancelled';revision:number;items:OrderLine[];subtotal:number;discount:number;total:number;reason:string};
export type GoodsReceipt=Common&{kind:'receipt';orderId:string;orderNumber:string;warehouseId:string;warehouseName:string;status:'posted'|'reversed';revision:number;items:ReceiptLine[];reversalNumber:string};
export type SupplierInvoice=Common&{kind:'invoice';vendorInvoiceNumber:string;dueDate:string;status:'open'|'partial'|'paid'|'settled'|'credited'|'supplier_credit';revision:number;items:BillLine[];subtotal:number;lineDiscount:number;invoiceDiscount:number;discount:number;total:number;paidAmount:number;remainingAmount:number;creditAmount:number;refundedAmount:number;supplierCreditBalance:number};
export type SupplierPayment=Common&{kind:'payment';invoiceId:string;vendorInvoiceNumber:string;method:'cash'|'transfer';amount:number};
export type ProcurementRecord=PurchaseOrder|GoodsReceipt|SupplierInvoice|SupplierPayment;
export type ProcurementContext={enabled:boolean;pending:boolean;correctionsEnabled?:boolean};
export type DraftLine={choice:Choice;quantity:string;unitPrice:string;discount:string};
export type OrderDraft={supplier:Choice|null;warehouse:Choice|null;date:string;note:string;items:DraftLine[]};
export type CommandBody={kind:string;[key:string]:unknown};
export const PROCUREMENT_MAX_ROWS=25;
const nf=new Intl.NumberFormat('en-US',{maximumFractionDigits:0});
export const iqMoney=(value:number)=>`${nf.format(value)} د.ع`;
export const iqNumber=(value:number)=>nf.format(value);
const dateFormatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Baghdad',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
export const postedDate=(date:Date|null)=>date?dateFormatter.format(date):'غير موثق';
export function procurementDay(now=new Date()){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Baghdad',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  return ['year','month','day'].map(x=>parts.find(p=>p.type===x)?.value??'').join('-');
}
export function parseInteger(input:string,positive=false){
  const numeric=input.trim().replace(/[٠-٩۰-۹]/g,d=>String(d.charCodeAt(0)>=0x6f0?d.charCodeAt(0)-0x6f0:d.charCodeAt(0)-0x660));
  if(!/^\d+$/.test(numeric))throw new Error('أدخل عدداً صحيحاً صالحاً دون كسور.');
  const value=Number(numeric);if(!Number.isSafeInteger(value)||value<(positive?1:0))throw new Error('الكمية أو المبلغ غير صالح.');return value;
}
export function checkDate(value:string,{future=false}={}){const normalized=value.trim(),d=new Date(`${normalized}T09:00:00Z`);if(!/^\d{4}-\d{2}-\d{2}$/.test(normalized)||!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==normalized||normalized<'1900-01-01'||normalized>'2100-12-31'||(!future&&normalized>procurementDay()))throw new Error('راجع التاريخ بالتنسيق YYYY-MM-DD.');return normalized;}
export function draftAmounts(quantity:string,unitPrice:string,discount:string){const q=parseInteger(quantity,true),p=parseInteger(unitPrice),d=parseInteger(discount||'0');const gross=q*p;if(!Number.isSafeInteger(gross)||d>gross)throw new Error('الخصم أو إجمالي السطر غير صالح.');return{quantity:q,unitPrice:p,discount:d,gross,total:gross-d};}
export function buildOrderBody(draft:OrderDraft,order?:PurchaseOrder):CommandBody{
  if(!draft.supplier||!draft.warehouse||!draft.items.length||draft.items.length>PROCUREMENT_MAX_ROWS)throw new Error('اختر المورد والمخزن وأضف أصناف الأمر.');
  if(new Set(draft.items.map(row=>row.choice.id)).size!==draft.items.length)throw new Error('الصنف مكرر في الأمر.');
  const items=draft.items.map(row=>{const values=draftAmounts(row.quantity,row.unitPrice,row.discount);return {productId:row.choice.id,quantity:values.quantity,unitPrice:values.unitPrice,discount:values.discount};});
  if(draft.note.trim().length>500)throw new Error('الملاحظة طويلة جداً.');
  return{kind:order?'purchaseOrderUpdate':'purchaseOrderCreate',...(order?{orderId:order.id,expectedRevision:order.revision}:{}),supplierId:draft.supplier.id,warehouseId:draft.warehouse.id,orderDate:checkDate(draft.date),items,note:draft.note.trim()};
}
export function makeOrderDraft(order?:PurchaseOrder):OrderDraft{
  return order?{supplier:{id:order.supplierId,name:order.supplierName},warehouse:{id:order.warehouseId,name:order.warehouseName},date:order.date,note:order.note,items:order.items.map(row=>({choice:{id:row.productId,name:row.productName,secondary:row.sku,unit:row.unit},quantity:String(row.quantity),unitPrice:String(row.unitPrice),discount:String(row.discount)}))}:{supplier:null,warehouse:null,date:procurementDay(),note:'',items:[]};
}
export function buildReceiptBody(order:PurchaseOrder,quantities:Record<string,string>,date:string,note:string):CommandBody{
  if(!['approved','partially_received'].includes(order.status))throw new Error('أمر الشراء غير قابل للاستلام.');const receiptDate=checkDate(date);if(receiptDate<order.date)throw new Error('تاريخ الاستلام قبل أمر الشراء.');
  const items=order.items.flatMap(row=>{const raw=(quantities[row.lineId]??'').trim();if(!raw||parseInteger(raw)===0)return[];const quantity=parseInteger(raw,true);if(quantity>row.quantity-row.receivedQty)throw new Error('الكمية أكبر من المتبقي في الأمر.');return[{lineId:row.lineId,quantity}];});
  if(!items.length)throw new Error('أدخل كمية الاستلام الفعلية لصنف واحد على الأقل.');return{kind:'purchaseReceipt',orderId:order.id,expectedRevision:order.revision,receiptDate,items,note:note.trim()};
}
export type BillDraftLine={quantity:string;unitPrice:string;discount:string};
export type BillDraft={vendorNumber:string;date:string;dueDate:string;discount:string;note:string;lines:Record<string,BillDraftLine>};
export function buildBillBody(receipt:GoodsReceipt,draft:BillDraft):CommandBody{
  if(receipt.status!=='posted')throw new Error('الاستلام غير متاح للفوترة.');const vendorInvoiceNumber=draft.vendorNumber.trim();if(!vendorInvoiceNumber||vendorInvoiceNumber.length>100)throw new Error('أدخل رقم فاتورة المورد الأصلي.');
  const invoiceDate=checkDate(draft.date),dueDate=draft.dueDate.trim()?checkDate(draft.dueDate,{future:true}):undefined;if(dueDate&&dueDate<invoiceDate)throw new Error('الاستحقاق قبل تاريخ الفاتورة.');
  let subtotal=0,lineDiscount=0;
  const items=receipt.items.flatMap(row=>{const input=draft.lines[row.lineId];if(!input?.quantity.trim()||parseInteger(input.quantity)===0)return[];const v=draftAmounts(input.quantity,input.unitPrice,input.discount);if(v.quantity>row.quantity-row.billedQty)throw new Error('الكمية تتجاوز غير المفوترة من الاستلام.');subtotal+=v.gross;lineDiscount+=v.discount;return[{receiptId:receipt.id,lineId:row.lineId,receiptRevision:receipt.revision,quantity:v.quantity,unitPrice:v.unitPrice,discount:v.discount}];});
  if(!items.length)throw new Error('أدخل كمية مفوترة فعلية لصنف واحد على الأقل.');const discount=parseInteger(draft.discount||'0');if(!Number.isSafeInteger(subtotal)||!Number.isSafeInteger(lineDiscount+discount)||lineDiscount+discount>subtotal)throw new Error('إجماليات أو خصومات الفاتورة غير صالحة.');
  return{kind:'supplierInvoice',supplierId:receipt.supplierId,vendorInvoiceNumber,invoiceDate,...(dueDate?{dueDate}:{}),items,discount,note:draft.note.trim()};
}
export function buildPaymentBody(invoice:SupplierInvoice,value:string,method:'cash'|'transfer'|undefined,note:string,confirmedActual:boolean):CommandBody{
  const amount=parseInteger(value,true);if(!confirmedActual||!method)throw new Error('أكد أن الدفع تم فعلياً وحدد طريقة الدفع.');if(!['open','partial'].includes(invoice.status)||amount>invoice.remainingAmount)throw new Error('المبلغ أكبر من المتبقي أو الفاتورة غير قابلة للدفع.');
  return{kind:'supplierPayment',invoiceId:invoice.id,expectedRevision:invoice.revision,method,amount,confirmedActual:true,note:note.trim()};
}
const invalid=():never=>{throw new Error('بيانات سجل المشتريات غير مكتملة أو غير متطابقة. راجع الإدارة.');};
const obj=(raw:unknown):Record<string,unknown>=>raw&&typeof raw==='object'&&!Array.isArray(raw)?raw as Record<string,unknown>:invalid();
const txt=(raw:unknown,required=false):string=>typeof raw==='string'&&(!required||raw.trim())?raw:required?invalid():'';
const val=(raw:unknown,positive=false):number=>typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=(positive?1:0)?raw:invalid();
const docId=(raw:unknown):string=>typeof raw==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(raw)?raw:invalid();
const arr=(raw:unknown):unknown[]=>Array.isArray(raw)&&raw.length>0&&raw.length<=PROCUREMENT_MAX_ROWS?raw:invalid();
const stamp=(raw:unknown):Date|null=>{try{const d=raw&&typeof raw==='object'&&typeof (raw as {toDate?:unknown}).toDate==='function'?(raw as {toDate:()=>Date}).toDate():raw;return d instanceof Date&&Number.isFinite(d.getTime())?d:null;}catch{return null;}};
function dateField(raw:unknown,optional=false){const s=txt(raw,!optional);if(!s&&optional)return'';const date=new Date(`${s}T09:00:00Z`);if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==s)return invalid();return s;}
function common(id:string,companyId:string,raw:Record<string,unknown>,numberKey:string,dateKey:string):Common{
  if(raw.companyId!==companyId||raw.financeVersion!==2)return invalid();return{id:docId(id),companyId,number:txt(raw[numberKey],true),supplierId:docId(raw.supplierId),supplierName:txt(raw.supplierName,true),date:dateField(raw[dateKey]),createdAt:stamp(raw.createdAt),note:txt(raw.note)};
}
function verifyLine(quantity:number,unitPrice:number,discount:number,gross:number,total:number){if(!Number.isSafeInteger(quantity*unitPrice)||quantity*unitPrice!==gross||gross-discount!==total||discount>gross)return invalid();}
export function decodeOrder(id:string,companyId:string,data:Record<string,unknown>):PurchaseOrder{
  const base=common(id,companyId,data,'orderNumber','orderDate');if(!['draft','approved','partially_received','received','closed','cancelled'].includes(String(data.status)))return invalid();
  const items=arr(data.items).map(raw=>{const r=obj(raw),row={lineId:docId(r.lineId),productId:docId(r.productId),productName:txt(r.productName,true),sku:txt(r.sku),unit:txt(r.unit,true),quantity:val(r.quantity,true),receivedQty:val(r.receivedQty),unitPrice:val(r.unitPrice),discount:val(r.discount),gross:val(r.gross),total:val(r.total)};verifyLine(row.quantity,row.unitPrice,row.discount,row.gross,row.total);if(row.receivedQty>row.quantity)return invalid();return row;});
  if(new Set(items.map(x=>x.lineId)).size!==items.length||new Set(items.map(x=>x.productId)).size!==items.length)return invalid();
  const subtotal=val(data.subtotal),discount=val(data.discount),total=val(data.total);if(items.reduce((s,x)=>s+x.gross,0)!==subtotal||items.reduce((s,x)=>s+x.discount,0)!==discount||subtotal-discount!==total)return invalid();
  return{...base,kind:'order',warehouseId:docId(data.warehouseId),warehouseName:txt(data.warehouseName,true),status:data.status as PurchaseOrder['status'],revision:val(data.revision,true),items,subtotal,discount,total,reason:txt(data.cancelReason)||txt(data.closeReason)};
}
export function decodeReceipt(id:string,companyId:string,data:Record<string,unknown>,state:Record<string,unknown>):GoodsReceipt{
  const base=common(id,companyId,data,'receiptNumber','receiptDate');if(state.receiptId!==id||!['posted','reversed'].includes(String(state.status)))return invalid();
  const billed=arr(state.billedLines).map(raw=>{const r=obj(raw);return{lineId:docId(r.lineId),billedQty:val(r.billedQty)};});
  const returned=state.returnedLines===undefined?null:arr(state.returnedLines).map(raw=>{const r=obj(raw);return{lineId:docId(r.lineId),returnedQty:val(r.returnedQty)};});
  const items=arr(data.items).map(raw=>{const r=obj(raw),lineId=docId(r.lineId),quantity=val(r.quantity,true),matching=billed.find(x=>x.lineId===lineId),matches=returned?.filter(x=>x.lineId===lineId);if(!matching||matching.billedQty>quantity||(returned&&matches?.length!==1))return invalid();const returnedQty=matches?.[0]?.returnedQty??0;if(returnedQty>matching.billedQty)return invalid();return{lineId,productId:docId(r.productId),productName:txt(r.productName,true),sku:txt(r.sku),unit:txt(r.unit,true),quantity,expectedUnitPrice:val(r.expectedUnitPrice),billedQty:matching.billedQty,returnedQty};});
  if(items.length!==billed.length||(returned&&returned.length!==items.length)||new Set(items.map(r=>r.lineId)).size!==items.length||new Set(billed.map(r=>r.lineId)).size!==billed.length)return invalid();
  return{...base,kind:'receipt',orderId:docId(data.orderId),orderNumber:txt(data.orderNumber,true),warehouseId:docId(data.warehouseId),warehouseName:txt(data.warehouseName,true),status:state.status as GoodsReceipt['status'],revision:val(state.revision,true),items,reversalNumber:txt(state.reversalNumber)};
}
export function decodeInvoice(id:string,companyId:string,data:Record<string,unknown>,state:Record<string,unknown>):SupplierInvoice{
  const base=common(id,companyId,data,'invoiceNumber','invoiceDate');if(data.status!=='posted'||state.invoiceId!==id||state.supplierId!==base.supplierId||!['open','partial','paid','settled','credited','supplier_credit'].includes(String(state.status)))return invalid();
  const items=arr(data.items).map(raw=>{const r=obj(raw),row={receiptId:docId(r.receiptId),receiptNumber:txt(r.receiptNumber,true),lineId:docId(r.lineId),productId:docId(r.productId),productName:txt(r.productName,true),unit:txt(r.unit,true),quantity:val(r.quantity,true),unitPrice:val(r.unitPrice),discount:val(r.discount),gross:val(r.gross),total:val(r.total)};verifyLine(row.quantity,row.unitPrice,row.discount,row.gross,row.total);return row;});
  const subtotal=val(data.subtotal),lineDiscount=val(data.lineDiscount),invoiceDiscount=val(data.invoiceDiscount),discount=val(data.discount),total=val(data.total),paidAmount=val(state.paidAmount),remainingAmount=val(state.remainingAmount);
  if(items.reduce((s,x)=>s+x.gross,0)!==subtotal||items.reduce((s,x)=>s+x.discount,0)!==lineDiscount||lineDiscount+invoiceDiscount!==discount||subtotal-discount!==total||state.total!==total)return invalid();
  const creditAmount=val(state.creditAmount??0),refundedAmount=val(state.refundedAmount??0),supplierCreditBalance=val(state.supplierCreditBalance??0);
  if(creditAmount>total||paidAmount>total||refundedAmount>paidAmount||remainingAmount!==Math.max(0,total-creditAmount-paidAmount+refundedAmount)||supplierCreditBalance!==Math.max(0,paidAmount-refundedAmount-total+creditAmount))return invalid();
  const status=supplierCreditBalance?'supplier_credit':remainingAmount?(paidAmount-refundedAmount?'partial':'open'):creditAmount?'credited':total?'paid':'settled';
  if(state.status!==status)return invalid();const net=subtotal-lineDiscount;let cumulative=0,allocated=0;
  const stored=state.creditLines===undefined?null:arr(state.creditLines).map(obj);if(stored&&stored.length!==items.length)return invalid();if(!stored&&creditAmount!==0)return invalid();
  const creditItems=items.map(row=>{cumulative+=row.total;const cumulativeDiscount=net?Number(BigInt(invoiceDiscount)*BigInt(cumulative)/BigInt(net)):0,creditCap=row.total-(cumulativeDiscount-allocated);allocated=cumulativeDiscount;
    const matches=stored?.filter(x=>x.receiptId===row.receiptId&&x.lineId===row.lineId);if(stored&&matches?.length!==1)return invalid();const line=matches?.[0],creditedQty=val(line?.creditedQty??0),creditedAmount=val(line?.creditedAmount??0),returnedQty=val(line?.returnedQty??0);
    if(creditedQty>row.quantity||returnedQty>creditedQty||creditedAmount!==Number(BigInt(creditCap)*BigInt(creditedQty)/BigInt(row.quantity)))return invalid();
    return{...row,creditCap,creditedQty,creditedAmount,returnedQty};});
  if(creditItems.reduce((sum,row)=>sum+row.creditedAmount,0)!==creditAmount)return invalid();
  return{...base,kind:'invoice',vendorInvoiceNumber:txt(data.vendorInvoiceNumber,true),dueDate:dateField(data.dueDate,true),status:state.status as SupplierInvoice['status'],revision:val(state.revision,true),items:creditItems,subtotal,lineDiscount,invoiceDiscount,discount,total,paidAmount,remainingAmount,creditAmount,refundedAmount,supplierCreditBalance};
}
export function decodePayment(id:string,companyId:string,data:Record<string,unknown>):SupplierPayment{
  if(data.companyId!==companyId||data.financeVersion!==2||data.direction!=='supplier'||data.origin!=='supplier_payment'||data.confirmedActual!==true||!['cash','transfer'].includes(String(data.method)))return invalid();
  const date=stamp(data.createdAt);if(!date)return invalid();
  return{id:docId(id),companyId,kind:'payment',number:txt(data.invoiceNumber,true),supplierId:docId(data.supplierId),supplierName:txt(data.supplierName,true),date:procurementDay(date),createdAt:date,note:txt(data.note),invoiceId:docId(data.supplierInvoiceId),vendorInvoiceNumber:txt(data.vendorInvoiceNumber,true),method:data.method as SupplierPayment['method'],amount:val(data.amount,true)};
}
export const orderStatusLabel=(status:PurchaseOrder['status'])=>({draft:'مسودة',approved:'معتمد',partially_received:'استلام جزئي',received:'مستلم بالكامل',closed:'مغلق المتبقي',cancelled:'ملغى'})[status];
export const invoiceStatusLabel=(status:SupplierInvoice['status'])=>({open:'مستحق',partial:'مدفوع جزئياً',paid:'مسدد',settled:'صفر مستحق',credited:'مسوّى بإشعار دائن',supplier_credit:'رصيد دائن لدى المورد'})[status];
export const recordStatus=(record:ProcurementRecord)=>record.kind==='order'?orderStatusLabel(record.status):record.kind==='receipt'?record.status==='posted'?'استلام مرحّل':'معكوس':record.kind==='invoice'?invoiceStatusLabel(record.status):'دفعة مسجلة';

export type CorrectionRecord={id:string;kind:'credits'|'refunds'|'paymentCorrections';invoiceId:string;number:string;date:string;amount:number;reason:string;method?:'cash'|'transfer';paymentId?:string;items?:{receiptNumber:string;productName:string;quantity:number;physicallyReturned:boolean;creditAmount:number}[]};
export type CorrectionView=CorrectionRecord['kind'];
export function decodeCorrection(kind:CorrectionView,id:string,companyId:string,data:Record<string,unknown>):CorrectionRecord{
 if(data.companyId!==companyId||data.financeVersion!==2)return invalid();const base={id:docId(id),kind,invoiceId:docId(data.invoiceId),reason:txt(data.reason,true)};
 if(kind==='credits'){if(data.confirmedVendorCredit!==true)return invalid();const items=arr(data.items).map(raw=>{const r=obj(raw);if(typeof r.physicallyReturned!=='boolean')return invalid();return{receiptNumber:txt(r.receiptNumber,true),productName:txt(r.productName,true),quantity:val(r.quantity,true),physicallyReturned:r.physicallyReturned,creditAmount:val(r.creditAmount)};});const amount=val(data.creditAmount);if(items.reduce((s,r)=>s+r.creditAmount,0)!==amount)return invalid();return{...base,number:txt(data.creditNumber,true)+' / '+txt(data.vendorCreditNumber,true),date:dateField(data.creditDate),amount,items};}
 if(!['cash','transfer'].includes(String(data.method)))return invalid();const method=data.method as 'cash'|'transfer';
 if(kind==='refunds'){if(data.origin!=='supplier_refund'||data.confirmedActual!==true)return invalid();return{...base,number:txt(data.invoiceNumber,true),date:dateField(data.actualDate),amount:val(data.amount,true),method};}
 if(data.origin!=='supplier_payment_correction'||data.confirmedErroneousRecord!==true||data.actualMoneyReceived!==false||data.paymentId!==id)return invalid();
 return{...base,number:txt(data.invoiceNumber,true),date:dateField(data.correctionDate),amount:val(data.amount,true),method,paymentId:docId(data.paymentId)};
}
