import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {useLocalSearchParams} from 'expo-router';
import {ActivityIndicator,Pressable,SafeAreaView,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native';
import {ErpMaskHeader,type ErpAction} from '../components/ErpMask';
import {DetailFields,RecordTable,RecordTabs,SelectedRecord,useRecordWorkspace} from '../components/RecordWorkspace';
import {confirmRecordAction} from '../components/confirmRecordAction';
import {useWorkspaceDraftGuard} from '../components/useWorkspaceDraftGuard';
import {FinanceCommandError} from '../finance/commandClient';
import {isCompanyAdmin,useCompanySession} from '../session/CompanySession';
import {matchesSearch} from '../searchText';
import {SupplierCorrectionHistory,SupplierCreditForm,SupplierRefundForm,PaymentCorrectionActions,PaymentCorrectionForm,CorrectionDetails} from './ProcurementCorrections';
import {BillForm,OrderForm,PaymentForm,ProcButton,ReasonForm,ReceiptForm,formError} from './ProcurementForms';
import {iqMoney,iqNumber,postedDate,procurementDay,recordStatus,type CommandBody,type GoodsReceipt,type ProcurementContext,type ProcurementRecord,type ProcurementView,type PurchaseOrder,type SupplierInvoice,type SupplierPayment,type CorrectionView,type CorrectionRecord} from './procurementModel';
import {procurementRepository,type ProcurementApi,type ReceiptReference} from './repository';

const views:{id:ProcurementView;label:string}[]=[{id:'orders',label:'أوامر الشراء'},{id:'receipts',label:'استلامات البضاعة'},{id:'invoices',label:'فواتير الموردين'},{id:'payables',label:'ذمم الموردين'},{id:'payments',label:'دفعات الموردين'}];
type Form={kind:'credit';record:SupplierInvoice}|{kind:'supplierRefund';record:SupplierInvoice}|{kind:'paymentCorrection';record:SupplierPayment;invoice:SupplierInvoice}|{kind:'order';record?:PurchaseOrder}|{kind:'receipt';record:PurchaseOrder}|{kind:'bill';record:GoodsReceipt}|{kind:'payment';record:SupplierInvoice}|{kind:'reason';command:'purchaseOrderCancel'|'purchaseOrderClose'|'purchaseReceiptReverse';record:PurchaseOrder|GoodsReceipt};
const targetKey:Record<ProcurementView,string>={orders:'orderId',receipts:'receiptId',invoices:'invoiceId',payables:'invoiceId',payments:'paymentId'};
const note=(r:ProcurementRecord)=>r.kind==='order'?iqMoney(r.total):r.kind==='receipt'?iqNumber(r.items.length)+' صنف':r.kind==='invoice'?iqMoney(r.remainingAmount):iqMoney(r.amount);
function Details({record:r}:{record:ProcurementRecord}){
  const basic=[{label:'رقم المستند',value:r.number},{label:'المورد',value:r.supplierName},{label:'الحالة',value:recordStatus(r)},{label:'تاريخ المستند',value:r.date||postedDate(r.createdAt)},{label:'وقت التسجيل (بغداد)',value:postedDate(r.createdAt)},{label:'الملاحظة',value:r.note||'—'}];
  if(r.kind==='order'){basic.push({label:'المخزن',value:r.warehouseName},{label:'القيمة المتوقعة فقط',value:iqMoney(r.total)},{label:'سبب الإلغاء / الإغلاق',value:r.reason||'—'});}
  if(r.kind==='receipt'){basic.push({label:'أمر الشراء',value:r.orderNumber},{label:'المخزن',value:r.warehouseName},{label:'مستند العكس',value:r.reversalNumber||'—'});}
  if(r.kind==='invoice'){basic.push({label:'رقم فاتورة المورد',value:r.vendorInvoiceNumber},{label:'تاريخ الاستحقاق',value:r.dueDate||'غير محدد'},{label:'إجمالي قبل الخصم',value:iqMoney(r.subtotal)},{label:'الخصم الإجمالي',value:iqMoney(r.discount)},{label:'إجمالي الفاتورة',value:iqMoney(r.total)},{label:'مدفوع فعلياً',value:iqMoney(r.paidAmount)},{label:'متبقي',value:iqMoney(r.remainingAmount)},{label:'إجمالي إشعارات المورد الدائنة',value:iqMoney(r.creditAmount)},{label:'استرداد مالي فعلي',value:iqMoney(r.refundedAmount)},{label:'رصيد دائن لدى المورد لهذه الفاتورة',value:iqMoney(r.supplierCreditBalance)},{label:'الاستحقاق',value:r.remainingAmount===0?'لا يوجد متبقي':!r.dueDate?'غير محدد':r.dueDate<procurementDay()?'متأخر':r.dueDate===procurementDay()?'اليوم':'لاحقاً'});}
  if(r.kind==='payment'){basic.push({label:'معرّف الدفعة المسجلة',value:r.id},{label:'فاتورة المورد',value:r.vendorInvoiceNumber},{label:'قيمة القيد الأصلي (راجع التصحيح)',value:iqMoney(r.amount)},{label:'طريقة الدفع',value:r.method==='cash'?'نقداً':'تحويل مصرفي مسجل'});}
  return <View style={styles.gap}><DetailFields fields={basic}/>
    {r.kind==='order'&&r.items.map(row=><DetailFields key={row.lineId} title={row.productName} fields={[{label:'المطلوب',value:iqNumber(row.quantity)+' '+row.unit},{label:'المستلم',value:iqNumber(row.receivedQty)},{label:'المتبقي غير المستلم',value:iqNumber(row.quantity-row.receivedQty)},{label:'السعر المتوقع',value:iqMoney(row.unitPrice)},{label:'الخصم المتوقع',value:iqMoney(row.discount)},{label:'قيمة السطر المتوقعة',value:iqMoney(row.total)}]}/>)}
    {r.kind==='receipt'&&r.items.map(row=><DetailFields key={row.lineId} title={row.productName} fields={[{label:'المستلم الأصلي',value:iqNumber(row.quantity)+' '+row.unit},{label:'المفوتر الأصلي',value:iqNumber(row.billedQty)},{label:'مرتجع مفوتر فعلياً',value:iqNumber(row.returnedQty)},{label:'متاح للفوترة',value:r.status==='reversed'?'غير متاح (معكوس)':iqNumber(row.quantity-row.billedQty)}]}/>)}
    {r.kind==='invoice'&&r.items.map(row=><DetailFields key={row.receiptId+':'+row.lineId} title={row.productName} fields={[{label:'رقم الاستلام',value:row.receiptNumber},{label:'الكمية المفوترة',value:iqNumber(row.quantity)+' '+row.unit},{label:'سعر الوحدة',value:iqMoney(row.unitPrice)},{label:'خصم السطر',value:iqMoney(row.discount)},{label:'إجمالي السطر',value:iqMoney(row.total)},{label:'الكمية الدائنة',value:iqNumber(row.creditedQty)},{label:'الكمية المرتجعة فعلياً',value:iqNumber(row.returnedQty)},{label:'القيمة الدائنة',value:iqMoney(row.creditedAmount)}]}/>)}
  </View>;
}
export function ProcurementWorkspace({companyId,userId,createApi=procurementRepository}:{companyId:string;userId:string;createApi?:(companyId:string,userId:string)=>ProcurementApi}){
  const api=useMemo(()=>createApi(companyId,userId),[companyId,userId,createApi]);
  const [view,setView]=useState<ProcurementView>('orders'),[rows,setRows]=useState<ProcurementRecord[]>([]),[cursor,setCursor]=useState<string|null>(null),[context,setContext]=useState<ProcurementContext|null>(null),[loadKey,setLoadKey]=useState(0),[loading,setLoading]=useState(true),[search,setSearch]=useState(''),[error,setError]=useState(''),[info,setInfo]=useState(''),[busy,setBusy]=useState(false),[form,setForm]=useState<Form|null>(null),[blocked,setBlocked]=useState(false),[focus,setFocus]=useState('');
  const runLock=useRef(false),generation=useRef(0);const discard=useCallback(()=>setForm(null),[]);useWorkspaceDraftGuard(!!form,busy,discard);
  const filtered=useMemo(()=>rows.filter(r=>(view!=='payables'||(r.kind==='invoice'&&r.remainingAmount>0))&&(!search.trim()||matchesSearch([r.number,r.supplierName,r.kind==='invoice'||r.kind==='payment'?r.vendorInvoiceNumber:'',r.kind==='receipt'?r.orderNumber:'',r.kind==='order'||r.kind==='receipt'?r.warehouseName:''].join(' '),search))),[rows,view,search]);
  const workspace=useRecordWorkspace(filtered,companyId+':'+userId+':'+view+':'+search);
  const selected=workspace.selected;
  useEffect(()=>{
    const ticket=++generation.current;let active=true;
    const load=async()=>{try{const ctx=await api.context();if(!active)return;setContext(ctx);setBlocked(ctx.pending);
      const page=await api.list(view);let loaded=page.records;
      if(focus&&!loaded.some(r=>r.id===focus)){const pinned=await api.byId(view,focus);loaded=[pinned,...loaded];}
      if(!active)return;setRows(loaded);setCursor(page.nextId);setError('');if(focus)workspace.open(focus);
    }catch(failure){if(active){setRows([]);setCursor(null);setContext(null);setError(formError(failure));}}finally{if(active)setLoading(false);}};
    void load();return()=>{active=false;if(generation.current===ticket)generation.current++;};
    // Selection callbacks intentionally follow the active view and current search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[api,view,loadKey,focus]);
  const refresh=(next=view,id='')=>{setView(next);setSearch('');setFocus(id);setRows([]);setCursor(null);setLoading(true);setError('');setContext(null);setLoadKey(key=>key+1);setForm(null);workspace.clear();};
  const guarded=(next:()=>void)=>{if(runLock.current||busy)return;if(form&&!blocked){confirmRecordAction('مغادرة النموذج','هل تريد تجاهل المسودة غير المحفوظة؟',next);}else next();};
  const more=async()=>{if(!cursor||loading||busy)return;const ticket=generation.current;setLoading(true);setError('');try{const page=await api.list(view,cursor);if(ticket!==generation.current)return;setRows(old=>[...old,...page.records.filter(r=>!old.some(x=>x.id===r.id))]);setCursor(page.nextId);}catch(failure){if(ticket===generation.current)setError(formError(failure));}finally{if(ticket===generation.current)setLoading(false);}};
  const enabled=!!context?.enabled&&!context.pending&&!blocked&&!busy&&!loading;const correctionsEnabled=enabled&&!!context?.correctionsEnabled;
  const run=async(body:CommandBody,destination:ProcurementView)=>{if(runLock.current||!enabled||(['supplierCredit','supplierRefund','supplierPaymentCorrection'].includes(body.kind)&&!correctionsEnabled))return;runLock.current=true;setBusy(true);setError('');setInfo('');
    try{const result=await api.mutate(body);const id=result[targetKey[destination]];setInfo('تم تأكيد المستند من الخادم.');refresh(destination,typeof id==='string'?id:'');}catch(failure){setError(formError(failure));if(failure instanceof FinanceCommandError&&failure.uncertain){setBlocked(true);setForm(null);setInfo('لا تعِد إدخال المعاملة. راجع نفس الطلب من شريط الاستعادة، ثم حدّث القائمة.');}}finally{runLock.current=false;setBusy(false);}};
  const commit=(body:CommandBody,dest:ProcurementView)=>{void run(body,dest);};
  const actions:ErpAction[]=[...(view==='orders'?[{key:'new' as const,label:'أمر شراء جديد',disabled:!enabled||!!form,onPress:()=>setForm({kind:'order'})}]:[]),{key:'refresh',disabled:busy,onPress:()=>guarded(()=>refresh())},{key:'view',disabled:!selected||!!form||busy,onPress:()=>workspace.open()},{key:'edit',disabled:!enabled||selected?.kind!=='order'||selected.status!=='draft'||!!form,onPress:()=>{if(selected?.kind==='order')setForm({kind:'order',record:selected});}}];
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
    <ErpMaskHeader title="إدارة المشتريات" actions={actions} selectedLabel={selected?.number}/>
    <Text style={styles.hint}>أمر شراء ← استلام فعلي ← فاتورة مورد ← دفعة مسجلة. هذه مستندات منفصلة؛ لا يُعد الاستلام ديناً أو دفعاً.</Text>
    <View style={styles.tabs}>{views.map(item=><Pressable key={item.id} accessibilityRole="tab" accessibilityState={{selected:item.id===view,disabled:busy}} disabled={busy} onPress={()=>{if(item.id!==view)guarded(()=>refresh(item.id));}} style={[styles.tab,item.id===view&&styles.active]}><Text style={[styles.tabText,item.id===view&&styles.activeText]}>{item.label}</Text></Pressable>)}</View>
    {context&&!context.enabled&&<Text style={styles.warning}>الوحدة تجريبية غير مفعّلة للترحيل لهذه الشركة. لا تستخدمها للمعاملات الفعلية قبل اكتمال إجراءات التصحيح والتدقيق.</Text>}
    {blocked&&<Text style={styles.warning}>طلب مالي سابق غير مؤكد. راجع نفس الطلب في شريط الاستعادة ثم حدّث القائمة. لا تنشئ معاملة بديلة.</Text>}
    {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}{!!info&&<Text accessibilityLiveRegion="polite" style={styles.info}>{info}</Text>}
    {form?<View style={styles.gap}>{form.kind==='credit'?<SupplierCreditForm invoice={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='supplierRefund'?<SupplierRefundForm invoice={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='paymentCorrection'?<PaymentCorrectionForm payment={form.record} invoice={form.invoice} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='order'?<OrderForm order={form.record} api={api} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='receipt'?<ReceiptForm order={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='bill'?<BillForm receipt={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:form.kind==='payment'?<PaymentForm invoice={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>:<ReasonForm kind={form.command} record={form.record} busy={busy||blocked} onCancel={()=>guarded(discard)} onCommit={commit}/>}</View>:<>
      <TextInput accessibilityLabel="بحث في المستندات المحملة" placeholder="بحث في المستندات المحملة" value={search} onChangeText={value=>{setSearch(value);workspace.clear();}} style={styles.input}/>
      <Text style={styles.hint}>محمل: {rows.length}، مطابق للعرض: {filtered.length}{cursor?' — توجد صفحات أخرى':''}. لا يمثل هذا العدد إجمالي سجلات الشركة.{view==='payables'?' الذمم المفتوحة فقط من الفواتير المحملة؛ لا يوجد إجمالي ذمم شامل.':''}</Text>
      <RecordTabs tab={workspace.tab} count={filtered.length} detailsEnabled={!!selected} onList={workspace.list} onDetails={()=>workspace.open()} busy={busy}/>
      {loading&&<ActivityIndicator accessibilityLabel="جارٍ تحميل السجلات"/>}
      <SelectedRecord title={selected?.number} subtitle={selected?.supplierName} index={workspace.index} total={filtered.length} onMove={workspace.move} busy={busy||loading}/>
      {workspace.tab==='list'||!selected?<RecordTable columns={[{label:'المستند / المورد',flex:1.55},{label:'الحالة'},{label:view==='invoices'||view==='payables'?'المتبقي':'القيمة / الكمية'}]} rows={filtered.map(r=>({id:r.id,label:r.number+' '+r.supplierName,cells:[{value:r.number,secondary:r.supplierName},{value:recordStatus(r),tone:r.kind==='invoice'&&r.remainingAmount>0?'warning':'neutral'},{value:note(r)}]}))} selectedId={selected?.id} onSelect={workspace.select} disabled={loading||busy} emptyLabel={loading?'يتم التحميل…':'لا توجد سجلات مطابقة في البيانات المحملة.'}/>:<Details record={selected}/>}
      {cursor&&<ProcButton label="تحميل المزيد من السجلات" secondary disabled={loading||busy} onPress={()=>void more()}/>}
      {selected&&<View style={styles.gap}>
        {selected.kind==='order'&&selected.status==='draft'&&<><ProcButton label="اعتماد أمر الشراء" disabled={!enabled} onPress={()=>confirmRecordAction('اعتماد أمر الشراء','الاعتماد يسمح بالاستلام لاحقاً، ولا يغير المخزون أو الذمم أو الدفعات.',()=>commit({kind:'purchaseOrderApprove',orderId:selected.id,expectedRevision:selected.revision},'orders'))}/><ProcButton label="إلغاء الأمر" secondary disabled={!enabled} onPress={()=>setForm({kind:'reason',command:'purchaseOrderCancel',record:selected})}/></>}
        {selected.kind==='order'&&['approved','partially_received'].includes(selected.status)&&<><ProcButton label="تسجيل استلام فعلي" disabled={!enabled} onPress={()=>setForm({kind:'receipt',record:selected})}/><ProcButton label={selected.status==='approved'?'إلغاء الأمر غير المستلم':'إغلاق الكمية المتبقية'} secondary disabled={!enabled} onPress={()=>setForm({kind:'reason',command:selected.status==='approved'?'purchaseOrderCancel':'purchaseOrderClose',record:selected})}/></>}
        {selected.kind==='receipt'&&selected.status==='posted'&&<>{selected.items.some(row=>row.billedQty<row.quantity)&&<ProcButton label="ترحيل فاتورة مورد" disabled={!enabled} onPress={()=>setForm({kind:'bill',record:selected})}/>}
          {selected.items.every(row=>row.billedQty===0)?<ProcButton label="عكس الاستلام غير المفوتر" secondary disabled={!enabled} onPress={()=>setForm({kind:'reason',command:'purchaseReceiptReverse',record:selected})}/>:<Text style={styles.warning}>الاستلام المفوتر لا يُعكس مباشرة. استخدم إشعار المورد الدائن المرتبط بفاتورته عند تفعيل التصحيحات.</Text>}</>}
        {selected.kind==='invoice'&&<>{selected.items.some(row=>row.creditedQty<row.quantity)&&<ProcButton label="تسجيل إشعار مورد دائن / مرتجع" disabled={!correctionsEnabled} onPress={()=>setForm({kind:'credit',record:selected})}/>} {selected.supplierCreditBalance>0&&<ProcButton label="تسجيل استرداد حقيقي من المورد" disabled={!correctionsEnabled} onPress={()=>setForm({kind:'supplierRefund',record:selected})}/>} {!context?.correctionsEnabled&&<Text style={styles.warning}>تصحيحات المشتريات غير مفعّلة لهذه الشركة.</Text>}<SupplierCorrectionHistory key={selected.id+selected.revision} api={api} invoice={selected}/>{selected.remainingAmount>0&&<ProcButton label="تسجيل دفعة مورد فعلية" disabled={!enabled} onPress={()=>setForm({kind:'payment',record:selected})}/>}<Text style={styles.hint}>الفاتورة المرحلة لا تُحذف ولا تُعدل. التصحيح بمستند مرتبط مستقل فقط؛ لا تعديل أو حذف للمستند الأصلي.</Text></>}
        {selected.kind==='payment'&&<PaymentCorrectionActions key={selected.id+loadKey} api={api} payment={selected} enabled={correctionsEnabled} onCorrect={invoice=>setForm({kind:'paymentCorrection',record:selected,invoice})}/>}
      </View>}
    </>}
  </ScrollView></SafeAreaView>;
}
function ReadOnlyReceiptReference({api,kind,id}:{api:ProcurementApi;kind:'receipt'|'reversal';id:string}){
  const [detail,setDetail]=useState<ReceiptReference|null>(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;void api.receiptReference(kind,id).then(value=>{if(active)setDetail(value);}).catch(failure=>{if(active)setError(formError(failure));});return()=>{active=false;};},[api,kind,id]);
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
    <ErpMaskHeader title={kind==='receipt'?'مرجع الاستلام (قراءة فقط)':'مرجع العكس (قراءة فقط)'} actions={[]}/>
    {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!detail&&!error&&<ActivityIndicator/>}
    {detail&&<>{detail.reversal&&<DetailFields title="مستند عكس الاستلام" fields={[{label:'رقم العكس',value:detail.reversal.number},{label:'وقت التسجيل (بغداد)',value:postedDate(detail.reversal.createdAt)},{label:'السبب',value:detail.reversal.reason},{label:'الأثر',value:'حركة مخزون عكسية فقط، دون ردّ مالي'}]}/>}<Details record={detail.receipt}/></>}
  </ScrollView></SafeAreaView>;
}
function ReadOnlySupplierReference({api,view,id}:{api:ProcurementApi;view:'payments'|'invoices';id:string}){
  const [detail,setDetail]=useState<{record:ProcurementRecord;correction:CorrectionRecord|null}|null>(null),[error,setError]=useState('');
  useEffect(()=>{let active=true;void Promise.all([api.byId(view,id),view==='payments'?api.paymentCorrection(id):Promise.resolve(null)]).then(([record,correction])=>{if(active)setDetail({record,correction});}).catch(failure=>{if(active)setError(formError(failure));});return()=>{active=false;};},[api,view,id]);
  return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}>
    <ErpMaskHeader title={view==='payments'?'مرجع دفعة المورد (قراءة فقط)':'مرجع فاتورة المورد (قراءة فقط)'} actions={[]}/>
    {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!detail&&!error&&<ActivityIndicator/>}
    {detail&&<><Details record={detail.record}/>{detail.correction&&<><Text style={styles.warning}>هذا القيد الأصلي مصحح ومستبعد من المدفوع الفعلي. لا يمثل التصحيح استلام أموال.</Text><CorrectionDetails record={detail.correction}/></>}</>}
  </ScrollView></SafeAreaView>;
}
function ReadOnlyCorrectionReference({api,kind,id}:{api:ProcurementApi;kind:CorrectionView;id:string}){
 const [record,setRecord]=useState<CorrectionRecord|null>(null),[error,setError]=useState('');
 useEffect(()=>{let active=true;void api.correctionById(kind,id).then(value=>{if(active)setRecord(value);}).catch(failure=>{if(active)setError(formError(failure));});return()=>{active=false;};},[api,kind,id]);
 const title=kind==='credits'?'مرجع إشعار المورد الدائن':kind==='refunds'?'مرجع الاسترداد الفعلي من المورد':'مرجع تصحيح قيد دفعة المورد';
 return <SafeAreaView style={styles.safe}><ScrollView contentContainerStyle={styles.content}><ErpMaskHeader title={title+' (قراءة فقط)'} actions={[]}/>{!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}{!record&&!error&&<ActivityIndicator/>}{record&&<CorrectionDetails record={record}/>}</ScrollView></SafeAreaView>;
}
export function ProcurementScreen(){
  const session=useCompanySession(),params=useLocalSearchParams<{receiptId?:string;reversalId?:string;paymentId?:string;invoiceId?:string;creditId?:string;supplierRefundId?:string;paymentCorrectionId?:string}>();
  const api=useMemo(()=>procurementRepository(session.companyId,session.user.uid),[session.companyId,session.user.uid]);
  const scope=session.companyId+':'+session.user.uid;
  if(!isCompanyAdmin(session))return <View style={styles.content}><Text style={styles.error}>هذه الوحدة متاحة لمالك الشركة أو المدير فقط.</Text></View>;
  const references=[['receipt',params.receiptId],['reversal',params.reversalId],['payments',params.paymentId],['invoices',params.invoiceId],['credits',params.creditId],['refunds',params.supplierRefundId],['paymentCorrections',params.paymentCorrectionId]] as const;
  const provided=references.filter(([,id])=>id!==undefined);
  if(provided.length){const [kind,id]=provided[0];if(provided.length!==1||typeof id!=='string'||! /^[A-Za-z0-9_-]{1,150}$/.test(id))return <View style={styles.content}><Text style={styles.error}>مرجع غير صالح.</Text></View>;
    if(kind==='receipt'||kind==='reversal')return <ReadOnlyReceiptReference key={scope+':'+kind+':'+id} api={api} kind={kind} id={id}/>;
    if(kind==='payments'||kind==='invoices')return <ReadOnlySupplierReference key={scope+':'+kind+':'+id} api={api} view={kind} id={id}/>;
    return <ReadOnlyCorrectionReference key={scope+':'+kind+':'+id} api={api} kind={kind} id={id}/>;
  }
  return <ProcurementWorkspace key={scope} companyId={session.companyId} userId={session.user.uid}/>;
}
const styles=StyleSheet.create({safe:{flex:1,backgroundColor:'#eef2f8'},content:{padding:12,paddingBottom:115,gap:12,width:'100%',maxWidth:1000,alignSelf:'center'},gap:{gap:10},tabs:{flexDirection:'row-reverse',flexWrap:'wrap',gap:6},tab:{flexGrow:1,flexBasis:100,padding:10,minHeight:44,borderRadius:8,borderColor:'#ccd8e5',borderWidth:1,backgroundColor:'#fff',justifyContent:'center'},active:{backgroundColor:'#246bfd',borderColor:'#246bfd'},tabText:{fontWeight:'800',color:'#264864',textAlign:'center'},activeText:{color:'#fff'},hint:{color:'#586b7c',fontSize:12,lineHeight:20,textAlign:'right'},warning:{padding:10,borderRadius:8,backgroundColor:'#fff2d6',color:'#925500',textAlign:'right',lineHeight:20},error:{color:'#aa2d24',textAlign:'right',fontWeight:'700'},info:{color:'#23714c',textAlign:'right',fontWeight:'700'},input:{padding:12,minHeight:44,backgroundColor:'#fff',borderColor:'#ccd8e5',borderWidth:1,borderRadius:8,textAlign:'right'}});
