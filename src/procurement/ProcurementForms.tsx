import { useEffect,useMemo,useRef,useState, type ReactNode } from 'react';
import { ActivityIndicator,Pressable,StyleSheet,Text,TextInput,View } from 'react-native';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { FinanceTenderPicker } from '../components/InvoiceFinanceControls';
import { BarcodeInput } from '../barcode/BarcodeInput';
import { matchesSearch } from '../searchText';
import { buildBillBody,buildOrderBody,buildPaymentBody,buildReceiptBody,draftAmounts,iqMoney,iqNumber,makeOrderDraft,parseInteger,procurementDay,PROCUREMENT_MAX_ROWS,type BillDraft,type Choice,type CommandBody,type GoodsReceipt,type MasterKind,type PurchaseOrder,type SupplierInvoice,type ProcurementView } from './procurementModel';
import type { ProcurementApi } from './repository';

export const formError=(error:unknown)=>error instanceof Error&&/[\u0600-\u06ff]/u.test(error.message)?error.message:'تعذر التحقق من البيانات. حاول مرة أخرى.';
export function ProcButton({label,onPress,disabled=false,secondary=false}:{label:string;onPress:()=>void;disabled?:boolean;secondary?:boolean}){
  return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={[styles.button,secondary&&styles.secondary,disabled&&styles.disabled]}><Text style={[styles.buttonText,secondary&&styles.secondaryText]}>{label}</Text></Pressable>;
}
function Input({label,value,onChangeText,disabled=false,number=false,maxLength=500}:{label:string;value:string;onChangeText:(v:string)=>void;disabled?:boolean;number?:boolean;maxLength?:number}){
  return <View style={styles.field}><Text style={styles.label}>{label}</Text><TextInput accessibilityLabel={label} value={value} onChangeText={onChangeText} editable={!disabled} maxLength={maxLength} keyboardType={number?'number-pad':'default'} autoCorrect={false} style={styles.input}/></View>;
}
function Frame({title,busy,error,onCancel,children}:{title:string;busy:boolean;error:string;onCancel:()=>void;children:ReactNode}){
  return <View style={styles.card}><Text style={styles.heading}>{title}</Text>{children}{!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}<ProcButton label="إغلاق النموذج" secondary disabled={busy} onPress={onCancel}/></View>;
}
export function MasterPicker({kind,api,onSelect,onClose,disabled}:{kind:MasterKind;api:ProcurementApi;onSelect:(value:Choice)=>void;onClose:()=>void;disabled:boolean}){
  const [records,setRecords]=useState<Choice[]>([]),[nextId,setNextId]=useState<string|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[term,setTerm]=useState(''),[direct,setDirect]=useState<Choice[]|null>(null),[limited,setLimited]=useState(false);
  const live=useRef(true),guard=useRef(false);
  useEffect(()=>{live.current=true;void api.masterList(kind).then(page=>{if(live.current){setRecords(page.records);setNextId(page.nextId);setLoaded(true);}}).catch(failure=>{if(live.current){setError(formError(failure));setLoaded(true);}});return()=>{live.current=false;};},[api,kind]);
  const loadMore=()=>{if(!nextId||guard.current)return;guard.current=true;setBusy(true);setError('');void api.masterList(kind,nextId).then(page=>{if(live.current){setRecords(old=>[...old,...page.records.filter(row=>!old.some(existing=>existing.id===row.id))]);setNextId(page.nextId);}}).catch(failure=>{if(live.current)setError(formError(failure));}).finally(()=>{guard.current=false;if(live.current)setBusy(false);});};
  const directSearch=()=>{const q=term.trim();if(!q||guard.current)return;guard.current=true;setBusy(true);setError('');void api.masterSearch(kind,q).then(result=>{if(live.current){setDirect(result.records);setLimited(result.limited);}}).catch(failure=>{if(live.current)setError(formError(failure));}).finally(()=>{guard.current=false;if(live.current)setBusy(false);});};
  const rows=direct??records.filter(row=>matchesSearch(`${row.name} ${row.secondary??''} ${row.id}`,term));
  return <View style={styles.picker}>
    <Text style={styles.heading}>{kind==='suppliers'?'اختر المورد':kind==='warehouses'?'اختر المخزن':'اختر صنف المخزون'}</Text>
    <Input label="بحث بالاسم أو الرمز" value={term} disabled={disabled||busy} onChangeText={value=>{setTerm(value);setDirect(null);setLimited(false);}} maxLength={120}/>
    <ProcButton label="بحث مباشر في سجلات الشركة" onPress={directSearch} secondary disabled={!term.trim()||busy||disabled}/>
    {kind==='products'&&<BarcodeInput label="بحث بالباركود" disabled={disabled||busy} onResolve={async barcode=>{const choice=await api.barcode(barcode);if(live.current)onSelect(choice);}}/>}
    <Text style={styles.hint}>{direct!==null?`نتائج البحث المباشر ${rows.length}${limited?' (محدودة — ضيق البحث)':''}`:`المحمل ${records.length} سجل نشط، المطابق ${rows.length}${nextId?' — يمكن تحميل المزيد':''}`}. لا تُضاف كمية تلقائياً بالبحث.</Text>
    {(!loaded||busy)&&<ActivityIndicator color="#246BFD"/>}
    {rows.map(row=><Pressable key={row.id} accessibilityRole="button" disabled={disabled||busy} onPress={()=>onSelect(row)} style={styles.choice}><Text style={styles.label}>{row.name}</Text><Text style={styles.hint}>{row.secondary||row.unit||row.id}</Text></Pressable>)}
    {loaded&&!busy&&!rows.length&&<Text style={styles.hint}>لا توجد نتائج مطابقة في السجلات المعروضة.</Text>}
    {direct===null&&!!nextId&&<ProcButton label="تحميل المزيد" onPress={loadMore} secondary disabled={busy||disabled}/>}
    {direct!==null&&<ProcButton label="الرجوع للصفحات المحمّلة" onPress={()=>setDirect(null)} secondary/>}
    {!!error&&<Text style={styles.error} accessibilityRole="alert">{error}</Text>}
    <ProcButton label="إغلاق الاختيار" onPress={onClose} secondary/>
  </View>;
}
export type Commit=(body:CommandBody,destination:ProcurementView)=>void;
export function OrderForm({order,api,busy,onCancel,onCommit}:{order?:PurchaseOrder;api:ProcurementApi;busy:boolean;onCancel:()=>void;onCommit:Commit}){
  const [draft,setDraft]=useState(()=>makeOrderDraft(order)),[picker,setPicker]=useState<MasterKind|null>(null),[error,setError]=useState('');
  const choose=(choice:Choice)=>{if(picker==='suppliers')setDraft(current=>({...current,supplier:choice}));else if(picker==='warehouses')setDraft(current=>({...current,warehouse:choice}));else if(picker==='products'){
    if(draft.items.some(row=>row.choice.id===choice.id)){setError('هذا الصنف موجود في الأمر؛ عدّل كميته.');return;}
    if(draft.items.length>=PROCUREMENT_MAX_ROWS){setError(`الحد الأقصى ${PROCUREMENT_MAX_ROWS} صنفاً.`);return;}
    setDraft(current=>({...current,items:[...current.items,{choice,quantity:'1',unitPrice:choice.referencePrice??'',discount:'0'}]}));
  }setPicker(null);setError('');};
  const preview=useMemo(()=>{try{const rows=draft.items.map(row=>draftAmounts(row.quantity,row.unitPrice,row.discount));const total=rows.reduce((sum,row)=>sum+row.total,0);return Number.isSafeInteger(total)?total:null;}catch{return null;}},[draft.items]);
  const save=()=>{try{const body=buildOrderBody(draft,order);setError('');onCommit(body,'orders');}catch(failure){setError(formError(failure));}};
  return <Frame title={order?'تعديل مسودة أمر شراء':'أمر شراء جديد (مسودة)'} busy={busy} error={error} onCancel={onCancel}>
    <Text style={styles.hint}>الأمر مجرد طلب؛ حفظه أو اعتماده لا يزيد المخزون ولا ينشئ ديناً أو دفعة.</Text>
    <ProcButton label={draft.supplier?`المورد: ${draft.supplier.name}`:'اختيار مورد مسجل'} secondary disabled={busy} onPress={()=>setPicker('suppliers')}/>
    <ProcButton label={draft.warehouse?`المخزن: ${draft.warehouse.name}`:'اختيار مخزن'} secondary disabled={busy} onPress={()=>setPicker('warehouses')}/>
    <Input label="تاريخ أمر الشراء YYYY-MM-DD" value={draft.date} onChangeText={date=>setDraft(current=>({...current,date}))} disabled={busy} maxLength={10}/>
    <ProcButton label="إضافة صنف مخزون" onPress={()=>setPicker('products')} disabled={busy}/>
    {!!picker&&<MasterPicker key={picker} kind={picker} api={api} onSelect={choose} onClose={()=>setPicker(null)} disabled={busy}/>}
    {draft.items.map((row,index)=><View key={row.choice.id} style={styles.line}>
      <Text style={styles.label}>{row.choice.name} · {row.choice.unit}</Text><Text style={styles.hint}>سعر الشراء المتوقع للتخطيط فقط؛ لا يغيّر سعر المنتج.</Text>
      <View style={styles.row}><Input label="الكمية" number disabled={busy} value={row.quantity} onChangeText={quantity=>setDraft(current=>({...current,items:current.items.map((item,i)=>i===index?{...item,quantity}:item)}))}/><Input label="سعر الوحدة المتوقع" number disabled={busy} value={row.unitPrice} onChangeText={unitPrice=>setDraft(current=>({...current,items:current.items.map((item,i)=>i===index?{...item,unitPrice}:item)}))}/></View>
      <Input label="خصم السطر المتوقع" number disabled={busy} value={row.discount} onChangeText={discount=>setDraft(current=>({...current,items:current.items.map((item,i)=>i===index?{...item,discount}:item)}))}/>
      <ProcButton label="إزالة الصنف من المسودة" secondary disabled={busy} onPress={()=>setDraft(current=>({...current,items:current.items.filter((_,i)=>i!==index)}))}/>
    </View>)}
    <Text style={styles.total}>القيمة المتوقعة: {preview===null?'راجع الكميات والأسعار':iqMoney(preview)}</Text>
    <Input label="الملاحظات" disabled={busy} value={draft.note} onChangeText={note=>setDraft(current=>({...current,note}))}/>
    <ProcButton label={busy?'جارٍ التأكد…':'حفظ المسودة'} disabled={busy||!!picker} onPress={save}/>
  </Frame>;
}
export function ReceiptForm({order,busy,onCancel,onCommit}:{order:PurchaseOrder;busy:boolean;onCancel:()=>void;onCommit:Commit}){
  const [quantities,setQuantities]=useState<Record<string,string>>({}),[date,setDate]=useState(procurementDay),[note,setNote]=useState(''),[error,setError]=useState('');
  const submit=()=>{try{const body=buildReceiptBody(order,quantities,date,note);setError('');confirmRecordAction('تسجيل استلام البضاعة','أكد أن البضاعة أُستلمت فعلياً بهذه الكميات. سيزداد المخزون فقط، دون إنشاء دين للمورد أو تسجيل دفع.',()=>onCommit(body,'receipts'));}catch(failure){setError(formError(failure));}};
  return <Frame title={`استلام جزئي أو كامل — ${order.number}`} busy={busy} error={error} onCancel={onCancel}>
    <Text style={styles.hint}>المورد: {order.supplierName} | المخزن: {order.warehouseName}. اكتب الكمية التي وصلت فعلياً فقط واترك بقية الأسطر فارغة.</Text>
    {order.items.filter(row=>row.receivedQty<row.quantity).map(row=><View key={row.lineId} style={styles.line}><Text style={styles.label}>{row.productName} · {row.unit}</Text><Text style={styles.hint}>المطلوب {iqNumber(row.quantity)} — المستلم {iqNumber(row.receivedQty)} — المتبقي {iqNumber(row.quantity-row.receivedQty)}</Text><Input label={`الكمية المستلمة — ${row.productName}`} value={quantities[row.lineId]??''} number disabled={busy} onChangeText={value=>setQuantities(current=>({...current,[row.lineId]:value}))}/></View>)}
    <Input label="تاريخ الاستلام YYYY-MM-DD" value={date} onChangeText={setDate} disabled={busy} maxLength={10}/><Input label="ملاحظة الاستلام" value={note} onChangeText={setNote} disabled={busy}/>
    <ProcButton label={busy?'جارٍ التأكد…':'تسجيل الاستلام الفعلي'} disabled={busy} onPress={submit}/>
  </Frame>;
}
export function BillForm({receipt,busy,onCancel,onCommit}:{receipt:GoodsReceipt;busy:boolean;onCancel:()=>void;onCommit:Commit}){
  const [draft,setDraft]=useState<BillDraft>(()=>({vendorNumber:'',date:procurementDay(),dueDate:'',discount:'0',note:'',lines:Object.fromEntries(receipt.items.map(row=>[row.lineId,{quantity:'',unitPrice:String(row.expectedUnitPrice),discount:'0'}]))})),[error,setError]=useState('');
  const change=(lineId:string,key:'quantity'|'unitPrice'|'discount',value:string)=>setDraft(current=>({...current,lines:{...current.lines,[lineId]:{...current.lines[lineId],[key]:value}}}));
  const preview=useMemo(()=>{try{const totals=Object.values(draft.lines).filter(row=>!!row.quantity.trim()&&parseInteger(row.quantity)>0).map(row=>draftAmounts(row.quantity,row.unitPrice,row.discount));const global=parseInteger(draft.discount||'0');const total=totals.reduce((sum,row)=>sum+row.total,0)-global;return Number.isSafeInteger(total)&&total>=0?total:null;}catch{return null;}},[draft]);
  const submit=()=>{try{const body=buildBillBody(receipt,draft);setError('');confirmRecordAction('ترحيل فاتورة المورد','تأكد من رقم الفاتورة الأصلية والكميات والأسعار الفعلية. ستنشأ ذمة للمورد فقط؛ لن يزيد المخزون مجدداً ولن يُصرف المال. لا يمكن تعديل فاتورة مرحلة في هذه النسخة.',()=>onCommit(body,'invoices'));}catch(failure){setError(formError(failure));}};
  return <Frame title={`فاتورة المورد — ${receipt.number}`} busy={busy} error={error} onCancel={onCancel}>
    <Text style={styles.hint}>المورد: {receipt.supplierName}. هذا النموذج يفوتر استلاماً واحداً، ويمكن الفوترة جزئياً. الفواتير المجمّعة لعدة استلامات تحتاج واجهة لاحقة؛ لا تقسّم نفس رقم فاتورة المورد إلى نسخ مكررة.</Text>
    <Input label="رقم فاتورة المورد الأصلي" value={draft.vendorNumber} onChangeText={vendorNumber=>setDraft(current=>({...current,vendorNumber}))} disabled={busy} maxLength={100}/>
    <View style={styles.row}><Input label="تاريخ الفاتورة" value={draft.date} disabled={busy} maxLength={10} onChangeText={date=>setDraft(current=>({...current,date}))}/><Input label="الاستحقاق (اختياري)" value={draft.dueDate} disabled={busy} maxLength={10} onChangeText={dueDate=>setDraft(current=>({...current,dueDate}))}/></View>
    {receipt.items.filter(row=>row.billedQty<row.quantity).map(row=><View key={row.lineId} style={styles.line}><Text style={styles.label}>{row.productName} | متاح للفوترة: {iqNumber(row.quantity-row.billedQty)}</Text><Text style={styles.hint}>راجع سعر المورد الفعلي، لا يُغيّر سعر الصنف المرجعي.</Text><View style={styles.row}><Input label="كمية الفاتورة" number disabled={busy} value={draft.lines[row.lineId].quantity} onChangeText={value=>change(row.lineId,'quantity',value)}/><Input label="سعر الوحدة الفعلي" number disabled={busy} value={draft.lines[row.lineId].unitPrice} onChangeText={value=>change(row.lineId,'unitPrice',value)}/></View><Input label="خصم السطر" number disabled={busy} value={draft.lines[row.lineId].discount} onChangeText={value=>change(row.lineId,'discount',value)}/></View>)}
    <Input label="خصم إضافي على الفاتورة" value={draft.discount} number disabled={busy} onChangeText={discount=>setDraft(current=>({...current,discount}))}/>
    <Text style={styles.total}>إجمالي الفاتورة المتوقع: {preview===null?'راجع القيم':iqMoney(preview)}</Text>
    <Input label="ملاحظة الفاتورة" value={draft.note} disabled={busy} onChangeText={note=>setDraft(current=>({...current,note}))}/><ProcButton label={busy?'جارٍ التأكد…':'ترحيل الفاتورة وإنشاء ذمة'} disabled={busy} onPress={submit}/>
  </Frame>;
}
export function PaymentForm({invoice,busy,onCancel,onCommit}:{invoice:SupplierInvoice;busy:boolean;onCancel:()=>void;onCommit:Commit}){
  const [amount,setAmount]=useState(''),[method,setMethod]=useState<'cash'|'transfer'|undefined>(),[note,setNote]=useState(''),[confirmed,setConfirmed]=useState(false),[error,setError]=useState('');
  const submit=()=>{try{const body=buildPaymentBody(invoice,amount,method,note,confirmed);setError('');confirmRecordAction('تأكيد تسجيل الدفعة الفعلية',`أكد أن المورد ${invoice.supplierName} استلم بالفعل هذا المبلغ. لا يقوم VIT بأي تحويل مالي.`,()=>onCommit(body,'payments'));}catch(failure){setError(formError(failure));}};
  return <Frame title={`تسجيل دفعة مورد — ${invoice.number}`} busy={busy} error={error} onCancel={onCancel}><Text style={styles.total}>المتبقي للمورد: {iqMoney(invoice.remainingAmount)}</Text><Text style={styles.hint}>سجّل مالاً دُفع بالفعل فقط. تاريخ التسجيل من الخادم، ولا يرسل التطبيق دفعات مالية.</Text><Input label="المبلغ المدفوع فعلياً" value={amount} onChangeText={setAmount} disabled={busy} number/><FinanceTenderPicker value={method} onChange={setMethod} disabled={busy}/><Input label="مرجع الدفع / ملاحظة" value={note} onChangeText={setNote} disabled={busy}/><Pressable accessibilityRole="checkbox" accessibilityState={{checked:confirmed,disabled:busy}} disabled={busy} onPress={()=>setConfirmed(value=>!value)} style={styles.choice}><Text style={styles.label}>{confirmed?'☑':'☐'} تم دفع المبلغ فعلياً للمورد</Text></Pressable><ProcButton label={busy?'جارٍ التأكد…':'تأكيد تسجيل الدفعة'} disabled={busy||!confirmed||!method} onPress={submit}/></Frame>;
}
export function ReasonForm({kind,record,busy,onCancel,onCommit}:{kind:'purchaseOrderCancel'|'purchaseOrderClose'|'purchaseReceiptReverse';record:PurchaseOrder|GoodsReceipt;busy:boolean;onCancel:()=>void;onCommit:Commit}){
  const [reason,setReason]=useState(''),[error,setError]=useState('');const reversing=kind==='purchaseReceiptReverse';const title=reversing?'عكس استلام غير مفوتر':kind==='purchaseOrderClose'?'إغلاق المتبقي من الأمر':'إلغاء أمر الشراء';
  const submit=()=>{if(!reason.trim()){setError('أدخل سبباً واضحاً.');return;}const body={kind,...(reversing?{receiptId:record.id}:{orderId:record.id}),expectedRevision:record.revision,reason:reason.trim()};confirmRecordAction(title,reversing?'أكد أن هذا تصحيح لاستلام غير مفوتر وأن الكميات متوفرة حالياً. سيُحفظ مستند عكس وحركات مخزون عكسية؛ لا تُحذف المستندات ولا يُسجل ردّ مال.':'يبقى الأمر محفوظاً بسجل تدقيق، ولا تتغير الكميات المستلمة أو الذمم أو الدفعات.',()=>onCommit(body,reversing?'receipts':'orders'));};
  return <Frame title={title} busy={busy} error={error} onCancel={onCancel}><Text style={styles.hint}>{record.number}</Text><Input label="السبب" maxLength={300} value={reason} onChangeText={setReason} disabled={busy}/><ProcButton label={`تأكيد ${title}`} disabled={busy||!reason.trim()} onPress={submit}/></Frame>;
}
const styles=StyleSheet.create({
  card:{padding:12,borderColor:'#d8e0eb',borderRadius:10,borderWidth:1,backgroundColor:'#fff',gap:10},heading:{fontWeight:'900',fontSize:16,color:'#183551',textAlign:'right'},hint:{color:'#586b7c',fontSize:12,lineHeight:20,textAlign:'right'},label:{fontWeight:'800',color:'#183551',textAlign:'right',fontSize:13},total:{textAlign:'right',fontSize:17,fontWeight:'900',color:'#183551'},error:{textAlign:'right',color:'#a23424',fontWeight:'700'},field:{flexGrow:1,flexBasis:120,minWidth:0,gap:5},input:{borderColor:'#d8e0eb',borderWidth:1,borderRadius:7,backgroundColor:'#f6f8fc',padding:10,minHeight:44,color:'#172d40',textAlign:'right'},row:{flexDirection:'row-reverse',gap:8,flexWrap:'wrap'},line:{padding:10,backgroundColor:'#f2f5f8',borderRadius:7,gap:7,borderWidth:1,borderColor:'#d8e0eb'},button:{minHeight:44,padding:10,justifyContent:'center',alignItems:'center',backgroundColor:'#246bfd',borderColor:'#246bfd',borderRadius:7,borderWidth:1},secondary:{backgroundColor:'#fff'},buttonText:{color:'#fff',fontWeight:'800',textAlign:'center'},secondaryText:{color:'#2464a7'},disabled:{opacity:.5},picker:{padding:10,borderColor:'#d8e0eb',borderWidth:1,borderRadius:8,gap:7,backgroundColor:'#f8fafc'},choice:{padding:12,borderColor:'#d8e0eb',borderWidth:1,borderRadius:7,backgroundColor:'#fff',minHeight:44},
});
