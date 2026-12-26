import {amount,conflict,dateValue,docId,fail,plus,record,tender,text,type Tender} from './financePolicy';
import {lineAmounts,normalizeVendorNumber,summarizeLines,todayBaghdad} from './procurementPolicy';
type Base={companyId:string;requestId:string;invoiceId:string;expectedRevision:number;reason:string;date:string};
export type CreditInputLine={receiptId:string;lineId:string;quantity:number;physicallyReturned:boolean};
export type CorrectionCommand=Base&(
 |{kind:'supplierCredit';vendorCreditNumber:string;normalizedVendorNumber:string;creditAmount:number;items:CreditInputLine[];confirmedVendorCredit:true}
 |{kind:'supplierRefund';amount:number;method:Tender;confirmedActual:true}
 |{kind:'supplierPaymentCorrection';paymentId:string;amount:number;method:Tender;confirmedErroneousRecord:true}
);
const kinds=new Set(['supplierCredit','supplierRefund','supplierPaymentCorrection']);
export const isCorrectionCommand=(raw:unknown)=>!!raw&&typeof raw==='object'&&kinds.has(String((raw as Record<string,unknown>).kind));
export function parseCorrection(raw:unknown):CorrectionCommand{
 const c=record(raw,'تصحيح المشتريات'),date=dateValue(c.date);if(date>todayBaghdad())return fail('التاريخ لا يمكن أن يكون بعد اليوم.');
 const base={companyId:docId(c.companyId,'الشركة'),requestId:docId(c.requestId,'الطلب'),invoiceId:docId(c.invoiceId,'فاتورة المورد'),expectedRevision:amount(c.expectedRevision,'الإصدار',true),reason:text(c.reason,'السبب والمرجع',300,true),date};
 if(base.requestId.length<16)return fail('رقم الطلب غير صالح.');
 if(c.kind==='supplierCredit'){
   if(c.confirmedVendorCredit!==true)return fail('أكد إشعار المورد الدائن الفعلي.');
   const creditNumber=normalizeVendorNumber(c.vendorCreditNumber);
   if(!Array.isArray(c.items)||!c.items.length||c.items.length>25)return fail('اختر الكميات المرتبطة بالفاتورة.');
   const items=c.items.map(raw=>{const row=record(raw,'سطر الإشعار الدائن');if(typeof row.physicallyReturned!=='boolean')return fail('حدد هل أعيدت البضاعة فعلياً أم لا.');return{receiptId:docId(row.receiptId,'الاستلام'),lineId:docId(row.lineId,'السطر'),quantity:amount(row.quantity,'الكمية',true),physicallyReturned:row.physicallyReturned};});
   if(new Set(items.map(x=>JSON.stringify([x.receiptId,x.lineId]))).size!==items.length)return fail('سطر مكرر في التصحيح.');
   return{...base,kind:c.kind,vendorCreditNumber:creditNumber.original,normalizedVendorNumber:creditNumber.normalized,creditAmount:amount(c.creditAmount,'المبلغ الدائن الفعلي'),items,confirmedVendorCredit:true};
 }
 if(c.kind==='supplierRefund'){
   if(c.confirmedActual!==true)return fail('أكد استلام المال فعلياً من المورد.');
   return{...base,kind:c.kind,amount:amount(c.amount,'المبلغ المسترد',true),method:tender(c.method),confirmedActual:true};
 }
 if(c.kind==='supplierPaymentCorrection'){
   if(c.confirmedErroneousRecord!==true)return fail('أكد أن هذا تصحيح لقيد تسجيل خاطئ وليس استلام مال فعلي.');
   return{...base,kind:c.kind,paymentId:docId(c.paymentId,'الدفعة'),amount:amount(c.amount,'المبلغ الأصلي',true),method:tender(c.method),confirmedErroneousRecord:true};
 }
 return fail('تصحيح غير مدعوم.');
}
export type BillCreditRow={receiptId:string;lineId:string;warehouseId:string;productId:string;productName:string;unit:string;quantity:number;unitPrice:number;discount:number;gross:number;total:number;creditCap:number};
const proportion=(value:number,numerator:number,denominator:number)=>denominator===0?0:Number(BigInt(value)*BigInt(numerator)/BigInt(denominator));
export function allocateCreditCaps(invoice:Record<string,unknown>):BillCreditRow[]{
 if(!Array.isArray(invoice.items)||!invoice.items.length||invoice.items.length>25)return conflict('أسطر الفاتورة غير موثقة.');
 const rows=invoice.items.map(raw=>{const row=record(raw,'سطر الفاتورة');const quantity=amount(row.quantity,'الكمية',true),unitPrice=amount(row.unitPrice,'سعر الوحدة'),discount=amount(row.discount,'الخصم'),computed=lineAmounts(quantity,unitPrice,discount);if(computed.gross!==row.gross||computed.total!==row.total)return conflict('أسعار الفاتورة الأصلية غير متطابقة.');
 return {receiptId:docId(row.receiptId,'الاستلام'),lineId:docId(row.lineId,'السطر'),warehouseId:docId(row.warehouseId,'المخزن'),productId:docId(row.productId,'الصنف'),productName:text(row.productName,'اسم الصنف',120,true),unit:text(row.unit,'الوحدة',40,true),quantity,unitPrice,...computed};});
 if(new Set(rows.map(r=>JSON.stringify([r.receiptId,r.lineId]))).size!==rows.length)return conflict('أسطر الفاتورة متكررة.');
 const totals=summarizeLines(rows,amount(invoice.invoiceDiscount,'خصم الفاتورة'));
 for(const key of ['subtotal','lineDiscount','invoiceDiscount','discount','total'] as const)if(invoice[key]!==totals[key])return conflict('إجماليات الفاتورة الأصلية غير متطابقة.');
 const net=totals.subtotal-totals.lineDiscount;let cumulative=0,allocated=0;
 return rows.map(row=>{cumulative=plus(cumulative,row.total);const cumulativeDiscount=proportion(totals.invoiceDiscount,cumulative,net),allocatedHere=cumulativeDiscount-allocated;allocated=cumulativeDiscount;return{...row,creditCap:row.total-allocatedHere};});
}
export type CreditProjection={receiptId:string;lineId:string;creditedQty:number;creditedAmount:number;returnedQty:number};
export function creditProjection(rows:BillCreditRow[],state:Record<string,unknown>):CreditProjection[]{
 if(state.creditLines===undefined){if((state.creditAmount??0)!==0)return conflict('تفاصيل الإشعار الدائن غير موثقة.');return rows.map(r=>({receiptId:r.receiptId,lineId:r.lineId,creditedQty:0,creditedAmount:0,returnedQty:0}));}
 if(!Array.isArray(state.creditLines)||state.creditLines.length!==rows.length)return conflict('حالة كميات الإشعار الدائن ناقصة.');
 const out=state.creditLines.map(x=>{const p=record(x,'حالة الإشعار الدائن'),receiptId=docId(p.receiptId,'الاستلام'),lineId=docId(p.lineId,'السطر'),row=rows.find(r=>r.receiptId===receiptId&&r.lineId===lineId);
 const creditedQty=amount(p.creditedQty,'الكمية الدائنة'),creditedAmount=amount(p.creditedAmount,'القيمة الدائنة'),returnedQty=amount(p.returnedQty,'الكمية المعادة');if(!row||creditedQty>row.quantity||returnedQty>creditedQty||creditedAmount!==proportion(row.creditCap,creditedQty,row.quantity))return conflict('حالة كميات الإشعار الدائن متعارضة.');return{receiptId,lineId,creditedQty,creditedAmount,returnedQty};});
 if(new Set(out.map(x=>JSON.stringify([x.receiptId,x.lineId]))).size!==rows.length||out.reduce((s,x)=>plus(s,x.creditedAmount),0)!==state.creditAmount)return conflict('إجماليات الإشعارات الدائنة غير متطابقة.');return out;
}
export function lineCredit(row:BillCreditRow,prior:CreditProjection,quantity:number){const next=plus(prior.creditedQty,quantity);if(next>row.quantity)return conflict('الكمية الدائنة تتجاوز الكمية الأصلية المتاحة.');return proportion(row.creditCap,next,row.quantity)-prior.creditedAmount;}
export type Payable={creditAmount:number;paidAmount:number;refundedAmount:number;remainingAmount:number;supplierCreditBalance:number;status:'open'|'partial'|'paid'|'settled'|'credited'|'supplier_credit'};
export function payable(total:number,creditAmount:number,paidAmount:number,refundedAmount:number):Payable{
 [total,creditAmount,paidAmount,refundedAmount].forEach(v=>amount(v,'قيمة الذمة'));
 if(creditAmount>total||paidAmount>total||refundedAmount>paidAmount)return conflict('إجماليات الذمة أو تصحيح الدفعات غير متطابقة.');
 const net=total-creditAmount,retained=paidAmount-refundedAmount,remainingAmount=Math.max(0,net-retained),supplierCreditBalance=Math.max(0,retained-net);
 const status=supplierCreditBalance?'supplier_credit':remainingAmount?(retained?'partial':'open'):creditAmount?'credited':total?'paid':'settled';
 return{creditAmount,paidAmount,refundedAmount,remainingAmount,supplierCreditBalance,status};
}
export function verifyPayable(invoice:Record<string,unknown>,state:Record<string,unknown>):Payable{
 const total=amount(invoice.total,'مجموع الفاتورة');if(state.total!==total)return conflict('إجمالي الفاتورة لا يطابق حالة الذمة.');
 const result=payable(total,amount(state.creditAmount??0,'إجمالي الإشعارات الدائنة'),amount(state.paidAmount,'المدفوع'),amount(state.refundedAmount??0,'المبلغ المسترد'));
 if(state.remainingAmount!==result.remainingAmount||(state.supplierCreditBalance??0)!==result.supplierCreditBalance||state.status!==result.status)return conflict('إجمالي حالة الذمة غير مطابق.');return result;
}
