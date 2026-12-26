import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { ErpMaskHeader } from '../components/ErpMask';
import { DetailFields, RecordTable, RecordTabs, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { router } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';
import { isLedgerAccessError, readOnlyLedgerRepository, type CurrentStock, type LedgerReadApi } from './ledgerRepository';
import {
  appendLedgerPage, filterMovements, filterTenders, ledgerCoverage, ledgerDateLabel, ledgerDefaultRange, ledgerNumber,
  ledgerPermission, linkedStockOperationId, linkedProcurementDocument, linkedSupplierPaymentId, linkedSupplierCorrection, ledgerScope, ledgerSignedQuantity, MOVEMENT_TYPES, movementTypeLabel, sortLoadedLedger,
  sourcesFor, summarizeTender, tenderMethodLabel, tenderVerificationLabel, validateLedgerRange,
  type LedgerContext, type LedgerCursor, type LedgerIdentity, type LedgerKind, type LedgerRange,
  type LedgerRecord, type LedgerSource, type MovementRecord, type MovementType, type TenderMethod, type TenderRecord,
} from './ledgerModel';

const titleFor = (kind: LedgerKind) => kind === 'movement' ? 'سجل حركات المخزون' : 'سجل النقد والتحويل الموثق';
const tenderDirection=(row:TenderRecord)=>row.direction==='supplierPayment'?(row.verification==='corrected'?'دفعة مورد مصححة':'دفعة مورد'):row.direction==='supplierRefund'?'استرداد فعلي من مورد':row.direction==='paymentCorrection'?'تصحيح قيد فقط':row.direction==='receipt'?'قبض':'ردّ مبلغ';
const label = (value: string) => value || 'غير موثق';
function errorMessage(error: unknown) {
  return isLedgerAccessError(error) ? 'ليس لديك صلاحية عرض هذا التقرير.' : error instanceof Error && /[\u0600-\u06ff]/u.test(error.message) ? error.message : 'تعذر تأكيد قراءة السجل من الخادم. تحقق من الاتصال وتفعيل القواعد المتوافقة.';
}
function Button({ text, onPress, disabled=false, secondary=false }: { text:string;onPress:()=>void;disabled?:boolean;secondary?:boolean }) {
  return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={[styles.button,secondary&&styles.buttonSecondary,disabled&&styles.disabled]}><Text style={[styles.buttonText,secondary&&styles.buttonTextSecondary]}>{text}</Text></Pressable>;
}
function Chip<T extends string>({ value, selected, title, onSelect }: { value:T;selected:T;title:string;onSelect:(value:T)=>void }) {
  const active=value===selected;
  return <Pressable accessibilityRole="button" accessibilityState={{selected:active}} onPress={()=>onSelect(value)} style={[styles.chip,active&&styles.chipActive]}><Text style={[styles.chipText,active&&styles.chipTextActive]}>{title}</Text></Pressable>;
}
function RangeControl({ applied, onApply, kind }: { applied:LedgerRange;onApply:(range:LedgerRange)=>void;kind:LedgerKind }) {
  const [expanded,setExpanded]=useState(false);
  const [mode,setMode]=useState<LedgerRange['mode']>(applied.mode);
  const [draft,setDraft]=useState(()=>applied.mode==='period'?applied:ledgerDefaultRange());
  const [error,setError]=useState('');
  const apply=()=>{try{const next=validateLedgerRange(mode==='all'?{mode:'all'}:{mode:'period',from:draft.from,to:draft.to});setError('');onApply(next);}catch(failure){setError(errorMessage(failure));}};
  return <View style={styles.card}>
    <Text style={styles.heading}>نطاق السجل من الخادم</Text>
    <View style={styles.rangeLine}><Text style={styles.hint}>النطاق المطبق:</Text><Text style={styles.dateRange}>{applied.mode==='all'?'كل السجلات (حتى بلا تاريخ)':`${applied.from} — ${applied.to}`}</Text></View>
    <Text style={styles.hint}>{applied.mode==='period'?'حسب وقت التسجيل في بغداد؛ السجلات بلا تاريخ خارج هذه الفترة.':'الكل: يشمل السجلات القديمة بلا تاريخ.'}</Text>
    <Button text={expanded?'إخفاء خيارات النطاق':'تغيير النطاق'} onPress={()=>setExpanded(value=>!value)} secondary/>
    {expanded&&<>
    <Text style={styles.hint}>{kind==='movement'?'حسب وقت تسجيل الحركة':'حسب وقت تسجيل الدفعة أو ردّ المبلغ'} في بغداد، وليس تاريخ الفاتورة الأصلي.</Text>
    <View style={styles.chips}><Chip value="period" selected={mode} title="فترة محددة" onSelect={setMode}/><Chip value="all" selected={mode} title="كل السجلات (حتى بلا تاريخ)" onSelect={setMode}/></View>
    {mode==='period'&&<View style={styles.fieldRow}>
      <View style={styles.field}><Text style={styles.label}>من تاريخ</Text><TextInput accessibilityLabel="تاريخ البداية" value={draft.from} onChangeText={from=>setDraft(current=>({...current,from}))} placeholder="YYYY-MM-DD" autoCapitalize="none" style={[styles.input,styles.dateInput]}/></View>
      <View style={styles.field}><Text style={styles.label}>إلى تاريخ</Text><TextInput accessibilityLabel="تاريخ النهاية" value={draft.to} onChangeText={to=>setDraft(current=>({...current,to}))} placeholder="YYYY-MM-DD" autoCapitalize="none" style={[styles.input,styles.dateInput]}/></View>
    </View>}
    <Button text="تطبيق النطاق وإعادة القراءة" onPress={apply}/>
    {applied.mode==='period'&&<Text style={styles.hint}>السجلات بدون تاريخ صالح لا تظهر في نطاق التاريخ؛ اختر كل السجلات لرؤيتها.</Text>}
    {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </>}
  </View>;
}

type SourcePages = Partial<Record<LedgerSource, LedgerCursor | null>>;
type LoadedState = { phase:'loading'|'ready'|'error'; records:LedgerRecord[]; next:SourcePages; context:LedgerContext|null; error:string; readAt:Date|null };
const initialState:LoadedState={phase:'loading',records:[],next:{},context:null,error:'',readAt:null};

export function LedgerReportWorkspace({ companyId,userId,kind,canOpenStockDocuments=false,createApi=readOnlyLedgerRepository }: { companyId:string;userId:string;kind:LedgerKind;canOpenStockDocuments?:boolean;createApi?:()=>LedgerReadApi }) {
  const [range,setRange]=useState<LedgerRange>(()=>ledgerDefaultRange());
  const [revision,setRevision]=useState(0);
  const identity=useMemo<LedgerIdentity>(()=>({companyId,userId,kind,range,includeSupplierPayments:kind==='tender'&&canOpenStockDocuments}),[companyId,userId,kind,range,canOpenStockDocuments]);
  return <LedgerResults key={ledgerScope(identity)+':'+revision} identity={identity} createApi={createApi} canOpenStockDocuments={canOpenStockDocuments} onRefresh={()=>setRevision(value=>value+1)} rangeControl={<RangeControl kind={kind} applied={range} onApply={next=>{setRange(next);setRevision(value=>value+1);}}/>}/>;
}
export function LedgerScreen({ kind }: { kind:LedgerKind }) {
  const session=useCompanySession();
  const allowed=ledgerPermission(kind,{status:'active',role:session.role,permissions:session.permissions});
  if(!allowed)return <SafeAreaView style={styles.screen}><View style={styles.content}><ErpMaskHeader title={titleFor(kind)} actions={[]}/><Text accessibilityRole="alert" style={styles.error}>لا تملك صلاحية عرض هذا التقرير.</Text></View></SafeAreaView>;
  return <LedgerReportWorkspace key={JSON.stringify([session.companyId,session.user.uid,kind,session.role,session.permissions])} companyId={session.companyId} userId={session.user.uid} kind={kind} canOpenStockDocuments={session.role==='owner'||session.role==='admin'}/>;
}

function LedgerResults({identity,createApi,onRefresh,rangeControl,canOpenStockDocuments}:{identity:LedgerIdentity;createApi:()=>LedgerReadApi;onRefresh:()=>void;rangeControl:ReactNode;canOpenStockDocuments:boolean}) {
  const api=useMemo(()=>createApi(),[createApi]);
  const [loaded,setLoaded]=useState<LoadedState>(initialState);
  const [busy,setBusy]=useState(false);
  const [queryText,setQueryText]=useState('');
  const [advanced,setAdvanced]=useState(false);
  const [warehouse,setWarehouse]=useState('');
  const [movementType,setMovementType]=useState<MovementType|'all'>('all');
  const [method,setMethod]=useState<TenderMethod|'all'>('all');
  const [direction,setDirection]=useState<TenderRecord['direction']|'all'>('all');
  const live=useRef(true), busyGuard=useRef(false);
  useEffect(()=>{
    let active=true; live.current=true;
    void (async()=>{
      const context=await api.context(identity);
      const pages=await Promise.all(sourcesFor(identity.kind,identity.includeSupplierPayments).map(async source=>({source,page:await api.page(identity,source)})));
      let rows:LedgerRecord[]=[];const next:SourcePages={};
      for(const {source,page} of pages){rows=appendLedgerPage(rows,page.records);next[source]=page.next;}
      if(active)setLoaded({phase:'ready',records:rows,next,context,error:'',readAt:new Date()});
    })().catch(error=>{if(active)setLoaded({...initialState,phase:'error',error:errorMessage(error)});});
    return ()=>{active=false;live.current=false;};
  },[api,identity]);
  const more=sourcesFor(identity.kind,identity.includeSupplierPayments).some(source=>!!loaded.next[source]);
  const loadMore=()=>{
    if(busyGuard.current||!more||loaded.phase!=='ready')return;
    busyGuard.current=true;setBusy(true);
    void (async()=>{
      const sources=sourcesFor(identity.kind,identity.includeSupplierPayments).filter(source=>!!loaded.next[source]);
      const pages=await Promise.all(sources.map(async source=>({source,page:await api.page(identity,source,loaded.next[source])})));
      let rows=loaded.records; const next={...loaded.next};
      for(const {source,page} of pages){rows=appendLedgerPage(rows,page.records);next[source]=page.next;}
      if(live.current)setLoaded({...loaded,records:rows,next,error:'',readAt:new Date()});
    })().catch(error=>{if(live.current){
      if(isLedgerAccessError(error))setLoaded({...initialState,phase:'error',error:errorMessage(error)});
      else setLoaded({...loaded,error:`لم تُضف صفحات جديدة. النتائج المحملة سابقاً فقط. ${errorMessage(error)}`});
    }}).finally(()=>{busyGuard.current=false;if(live.current)setBusy(false);});
  };
  const movements=useMemo(()=>filterMovements(loaded.records.filter((row):row is MovementRecord=>row.source==='inventoryMovements'),{query:queryText,warehouse,type:movementType}),[loaded.records,queryText,warehouse,movementType]);
  const tenders=useMemo(()=>filterTenders(loaded.records.filter((row):row is TenderRecord=>row.source!=='inventoryMovements'),{query:queryText,method,direction}),[loaded.records,queryText,method,direction]);
  const rows=useMemo(()=>sortLoadedLedger<LedgerRecord>(identity.kind==='movement'?movements:tenders),[identity.kind,movements,tenders]);
  const workspace=useRecordWorkspace(rows,JSON.stringify([ledgerScope(identity),queryText,warehouse,movementType,method,direction]));
  const selected=workspace.selected;
  const tab=selected?workspace.tab:'list';
  const tenderSummary=useMemo(()=>summarizeTender(tenders),[tenders]);
  return <SafeAreaView style={styles.screen}>
    <View style={styles.header}><ErpMaskHeader title={titleFor(identity.kind)} selectedLabel={selected?(selected.source==='inventoryMovements'?selected.productLabel||selected.productId:selected.invoiceNumber||selected.documentId):undefined} actions={[
      {key:'view',disabled:!selected||busy,onPress:()=>workspace.open()}, {key:'search',label:'تحديث القراءة',disabled:busy||loaded.phase==='loading',onPress:onRefresh},
    ]}/></View>
    <ScrollView key={tab} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.intro}>تقرير للقراءة فقط. لا يرحّل معاملات أو يعدّل الأرصدة.</Text>
      {tab==='list'&&rangeControl}
      {loaded.phase==='loading'&&<ActivityIndicator color="#246BFD" accessibilityLabel="جارٍ قراءة السجل"/>}
      {loaded.phase==='error'&&<View style={styles.card}><Text accessibilityRole="alert" style={styles.error}>{loaded.error}</Text><Button text="إعادة المحاولة" onPress={onRefresh}/></View>}
      {loaded.phase==='ready'&&<>
        {tab==='list'&&<>
        <View style={styles.card}>
          <Text style={styles.heading}>تصفية الصفحات المحمّلة فقط</Text>
          <Text accessibilityLiveRegion="polite" style={styles.count}>تم تحميل {ledgerNumber(loaded.records.length)} سجل من المصدر | مطابق للفلتر {ledgerNumber(rows.length)}</Text>
          <Text style={styles.hint}>{identity.kind==='movement'?'البحث ضمن المحمل؛ الأسماء الحالية ليست محفوظة تاريخياً.':'البحث ضمن الصفحات المحملة فقط.'}</Text>
          <TextInput accessibilityLabel="بحث في السجلات المحملة" value={queryText} onChangeText={setQueryText} placeholder={identity.kind==='movement'?'الصنف، الرمز، المرجع أو الملاحظة':'رقم الفاتورة أو إشعار الإرجاع أو المرجع'} style={styles.input}/>
          <Button text={advanced?'إخفاء الفلاتر المتقدمة':'الفلاتر المتقدمة'} onPress={()=>setAdvanced(value=>!value)} secondary/>
          {advanced&&(identity.kind==='movement'?<>
            <TextInput accessibilityLabel="تصفية المخزن المحمل" value={warehouse} onChangeText={setWarehouse} placeholder="اسم المخزن الحالي أو معرّفه" style={styles.input}/>
            <View style={styles.chips}><Chip value="all" selected={movementType} title="كل الأنواع" onSelect={setMovementType}/>{Object.entries(MOVEMENT_TYPES).map(([key,title])=><Chip key={key} value={key as MovementType} selected={movementType} title={title} onSelect={setMovementType}/>)}<Chip value="unknown" selected={movementType} title="نوع غير موثق" onSelect={setMovementType}/></View>
          </>:<>
            <View style={styles.chips}><Chip value="all" selected={direction} title="كل السجلات" onSelect={setDirection}/><Chip value="receipt" selected={direction} title="قبض" onSelect={setDirection}/><Chip value="refund" selected={direction} title="ردّ مبلغ" onSelect={setDirection}/>{identity.includeSupplierPayments&&<><Chip value="supplierPayment" selected={direction} title="دفعة مورد" onSelect={setDirection}/><Chip value="supplierRefund" selected={direction} title="استرداد من مورد" onSelect={setDirection}/><Chip value="paymentCorrection" selected={direction} title="تصحيح قيد (غير نقدي)" onSelect={setDirection}/></>}</View>
            <View style={styles.chips}><Chip value="all" selected={method} title="كل طرق الدفع" onSelect={setMethod}/><Chip value="cash" selected={method} title="نقدي" onSelect={setMethod}/><Chip value="transfer" selected={method} title="تحويل" onSelect={setMethod}/><Chip value="unknown" selected={method} title="طريقة غير موثقة" onSelect={setMethod}/></View>
          </>)}
          <Text style={styles.hint}>{more?'توجد صفحات إضافية في نطاق الخادم. الأعداد والإجماليات ليست كل نتائج الفترة.':'انتهت الصفحات المتاحة في نطاق القراءة؛ لا يعني اكتمال التاريخ المحاسبي.'} القراءة المتتابعة ليست لقطة واحدة، حدّث لآخر البيانات.</Text>
          {!!loaded.readAt&&<Text style={styles.hint}>آخر صفحة مؤكدة: {ledgerDateLabel(loaded.readAt)}</Text>}
          {!!loaded.error&&<Text accessibilityRole="alert" style={styles.error}>{loaded.error}</Text>}
        </View>
        {identity.kind==='tender'&&<View style={styles.card}>
          <Text style={styles.heading}>المبالغ الموثقة في الصفحات المعروضة المطابقة فقط (د.ع)</Text>
          <Text style={styles.warning}>{ledgerCoverage(identity.range,loaded.context)} لا يحسب التقرير رصيد البنك أو الصندوق ولا يشمل المصروفات. {identity.includeSupplierPayments?'دفعات الموردين واسترداد المال منهم تعرض مستقلة عن رد العملاء. القيد الخاطئ المصحح مستبعد حتى لو وقع التصحيح خارج الفترة المختارة؛ التصحيح نفسه لا يمثل مالاً مستلماً. القراءة ليست لقطة محاسبية مغلقة.':'عرض دفعات الموردين للمالك والمدير فقط.'}</Text>
          {!tenderSummary.overflow?<View style={styles.summary}>
            <Summary label="قبض نقدي موثق" value={tenderSummary.cashReceived}/><Summary label="ردّ نقدي موثق" value={tenderSummary.cashRefunded}/>
            <Summary label="قبض بتحويل موثق" value={tenderSummary.transferReceived}/><Summary label="ردّ بتحويل موثق" value={tenderSummary.transferRefunded}/>
            <Summary label="قبض قديم — طريقة غير موثقة" value={tenderSummary.legacyReceived}/>{identity.includeSupplierPayments&&<><Summary label="دفعات موردين نقدية موثقة" value={tenderSummary.supplierCashPaid}/><Summary label="دفعات موردين بتحويل موثقة" value={tenderSummary.supplierTransferPaid}/><Summary label="استرداد نقد فعلي من موردين" value={tenderSummary.supplierCashRefunded}/><Summary label="استرداد تحويل فعلي من موردين" value={tenderSummary.supplierTransferRefunded}/></>}
          </View>:<Text style={styles.error}>تعذر جمع المبالغ بأمان؛ راجع السجلات المعروضة دون إجمالي.</Text>}
          <Text style={styles.hint}>{ledgerNumber(tenderSummary.documentedCount)} حدث موثق، {ledgerNumber(tenderSummary.legacyCount)} قبض قديم، {ledgerNumber(tenderSummary.unverifiedCount)} سجل غير مكتمل مستبعد من المبالغ الموثقة. لا يُعدّ إرجاع فاتورة أو إشعار دائن إثباتاً لردّ المال.</Text>
          {identity.includeSupplierPayments&&<Text style={styles.hint}>{ledgerNumber(tenderSummary.correctedPaymentCount)} قيد دفعة مورد مصحح مستبعد من المدفوع الفعلي، {ledgerNumber(tenderSummary.noncashCorrectionCount)} مستند تصحيح قيد (لا حركة نقدية) ضمن السجلات المعروضة.</Text>}
        </View>}
        {identity.kind==='movement'&&<Text style={styles.hint}>حركات المخزون تسجل تغير الكمية فقط. لا تُجمع كميات أصناف مختلفة، ولا يُستنتج منها رصيد تاريخي أو قيمة مخزون. الحركات غير المكتملة ضمن النتائج: {ledgerNumber(movements.filter(row=>row.incomplete).length)}.</Text>}
        </>}
        {tab==='details'&&!!loaded.error&&<Text accessibilityRole="alert" style={styles.error}>{loaded.error}</Text>}
        <RecordTabs tab={tab} count={rows.length} detailsEnabled={!!selected} onList={workspace.list} onDetails={()=>workspace.open()} busy={busy}/>
        {tab==='list'?<>
          <RecordTable disabled={busy} selectedId={selected?.id} onSelect={workspace.select} emptyLabel={more?'لا توجد سجلات مطابقة في الصفحات المحملة؛ يمكن تحميل المزيد.':'لا توجد سجلات مطابقة في نطاق القراءة.'}
            columns={identity.kind==='movement'?[{label:'الصنف / المخزن',flex:1.55},{label:'الحركة / التاريخ',flex:1.35},{label:'الكمية'}]:[{label:'المرجع / التاريخ',flex:1.45},{label:'الاتجاه / الطريقة',flex:1.35},{label:'المبلغ'}]}
            rows={rows.map(row=>row.source==='inventoryMovements'?{id:row.id,label:`${row.productLabel||row.productId} ${movementTypeLabel(row)}`,cells:[{value:row.productLabel||label(row.productId),secondary:row.warehouseLabel||row.warehouseId},{value:movementTypeLabel(row),secondary:ledgerDateLabel(row.date)},{value:ledgerSignedQuantity(row.quantity),tone:row.incomplete?'warning':row.quantity!==null&&row.quantity<0?'danger':'good'}]}:{id:row.id,label:`${row.invoiceNumber||row.documentId} ${tenderDirection(row)}`,cells:[{value:row.creditNumber||row.invoiceNumber||row.documentId,secondary:ledgerDateLabel(row.date)},{value:tenderDirection(row),secondary:tenderMethodLabel(row.method)},{value:ledgerNumber(row.amount),tone:row.verification==='documented'?'good':'warning'}]})}/>
          {more&&<Button text={busy?'جارٍ تحميل صفحات أخرى…':'تحميل المزيد من المصدر'} secondary disabled={busy} onPress={loadMore}/>}
        </>:selected&&<>
          <SelectedRecord title={selected.source==='inventoryMovements'?selected.productLabel||label(selected.productId):selected.creditNumber||selected.invoiceNumber||selected.documentId} subtitle="التنقل بين السجلات المحملة المطابقة فقط" index={workspace.index} total={rows.length} onMove={workspace.move} busy={busy}/>
          {selected.source==='inventoryMovements'?<MovementDetails key={selected.id} row={selected} identity={identity} api={api} canOpenStockDocuments={canOpenStockDocuments} onDenied={()=>setLoaded({...initialState,phase:'error',error:'ليس لديك صلاحية عرض هذا التقرير.'})}/>:<TenderDetails row={selected} canOpenDocuments={canOpenStockDocuments}/>}
        </>}
      </>}
    </ScrollView>
  </SafeAreaView>;
}
function Summary({label:caption,value}:{label:string;value:number}) {return <View style={styles.summaryCell}><Text style={styles.hint}>{caption}</Text><Text style={styles.summaryAmount}>{ledgerNumber(value)}</Text></View>;}
function MovementDetails({row,identity,api,onDenied,canOpenStockDocuments}:{row:MovementRecord;identity:LedgerIdentity;api:LedgerReadApi;onDenied:()=>void;canOpenStockDocuments:boolean}) {
  const operationId=linkedStockOperationId(row,canOpenStockDocuments),purchase=linkedProcurementDocument(row,canOpenStockDocuments);
  const [stock,setStock]=useState<CurrentStock|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
  const fetchBalance=()=>{if(busy)return;setBusy(true);setError('');setStock(null);void api.currentStock(identity,row).then(value=>{if(live.current)setStock(value);}).catch(failure=>{if(live.current){if(isLedgerAccessError(failure))onDenied();else setError(errorMessage(failure));}}).finally(()=>{if(live.current)setBusy(false);});};
  return <>
    {!!row.incomplete&&<Text style={styles.warning}>بعض بيانات هذه الحركة قديمة أو غير متطابقة؛ نعرض ما هو محفوظ فقط دون تصحيح أو استنتاج.</Text>}
    <DetailFields title="بيانات الحركة المحفوظة" fields={[
      {label:'نوع الحركة',value:movementTypeLabel(row)},{label:'وقت التسجيل (بغداد)',value:ledgerDateLabel(row.date)},
      {label:'الصنف (الاسم الحالي)',value:label(row.productLabel)},{label:'رمز الصنف الحالي',value:label(row.productSku)},
      {label:'معرّف الصنف',value:label(row.productId)},{label:'المخزن (الاسم الحالي)',value:label(row.warehouseLabel)},
      {label:'معرّف المخزن',value:label(row.warehouseId)},{label:'التغير المسجل في الكمية',value:ledgerSignedQuantity(row.quantity)},
      {label:'الكمية قبل الحركة (إن حُفظت)',value:ledgerNumber(row.beforeQuantity)},{label:'الكمية بعد الحركة (إن حُفظت)',value:ledgerNumber(row.afterQuantity)},
      {label:'نوع المرجع المحفوظ',value:label(row.referenceType)},{label:'معرّف المرجع',value:label(row.referenceId)},
      {label:'معرّف إشعار الإرجاع (إن وجد)',value:label(row.creditNoteId)},{label:'الملاحظة / رقم المستند المحفوظ',value:label(row.note)},
      {label:'معرّف المنشئ',value:label(row.createdBy)},{label:'معرّف الحركة',value:row.documentId},
    ]}/>
    {!!operationId&&<Button text="فتح مستند التحويل / الجرد المرتبط" onPress={()=>router.push({pathname:'/stock-operations',params:{operationId}})} secondary/>}
    {!!purchase&&<Button text={purchase.kind==='receipt'?'فتح مستند استلام المشتريات المرتبط':purchase.kind==='reversal'?'فتح مستند عكس الاستلام المرتبط':'فتح إشعار المورد الدائن / المرتجع المرتبط'} onPress={()=>router.push({pathname:'/procurement',params:purchase.kind==='receipt'?{receiptId:purchase.id}:purchase.kind==='reversal'?{reversalId:purchase.id}:{creditId:purchase.id}})} secondary/>}
    <View style={styles.card}><Text style={styles.heading}>كمية المخزون الحالية في المخزن</Text><Text style={styles.hint}>قراءة مستقلة من سجل المخزون الآن، وليست كمية الحركة السابقة أو قيمة محاسبية.</Text>
      <Button text={busy?'جارٍ التأكد…':'قراءة الكمية الحالية من المصدر'} onPress={fetchBalance} disabled={busy||!row.productId||!row.warehouseId} secondary/>
      {!!stock&&<Text accessibilityLiveRegion="polite" style={styles.count}>{stock.kind==='found'?`الكمية المسجلة حالياً: ${ledgerNumber(stock.quantity)} | آخر تحديث محفوظ: ${ledgerDateLabel(stock.observedAt)}`:'لا يوجد سجل كمية للمخزن والصنف؛ لا نستنتج أن الرصيد صفر.'}</Text>}
      {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    </View>
  </>;
}
function TenderDetails({row,canOpenDocuments}:{row:TenderRecord;canOpenDocuments:boolean}) {
  const paymentId=linkedSupplierPaymentId(row,canOpenDocuments),correction=linkedSupplierCorrection(row,canOpenDocuments);
  return <>
    <Text style={row.verification==='documented'?styles.hint:styles.warning}>{tenderVerificationLabel(row)}. {row.verification==='unverified'?'السجل غير مكتمل، ولا يعد دفعاً أو استرداداً فعلياً موثقاً.':row.verification==='corrected'?'القيد الأصلي مصحح ومستبعد من المدفوع الفعلي. لا يعني استلام مال.':row.direction==='paymentCorrection'?'تصحيح تسجيل خاطئ، ليس استرداداً فعلياً ولا ينفذ تحويلاً.':row.direction==='supplierRefund'?'استرداد مالي فعلي من المورد، يسجل كحدث مستقل لا كرد مبلغ للعميل.':row.direction==='supplierPayment'?'عرض دفعة مورد مسجلة فعلياً خارج النظام، لا ينفذ تحويلاً ولا يستنتج رصيداً.':row.direction==='refund'?'عرض حدث ردّ مبلغ محفوظ، لا استنتاج من المرتجع.':'عرض قبض مرتبط بالسجل، لا يعني رصيد الصندوق أو البنك.'}</Text>
    <DetailFields title="الحدث المالي المحفوظ" fields={[
      {label:'الاتجاه',value:tenderDirection(row)},{label:'حالة التوثيق',value:tenderVerificationLabel(row)},
      {label:'وقت التسجيل (بغداد)',value:ledgerDateLabel(row.date)},{label:row.direction==='paymentCorrection'||row.verification==='corrected'?'طريقة القيد الأصلي':'طريقة الدفع أو الاسترداد',value:tenderMethodLabel(row.method)},
      {label:row.direction==='paymentCorrection'||row.verification==='corrected'?'قيمة القيد (ليس حركة نقدية)':'المبلغ المسجل (د.ع)',value:ledgerNumber(row.amount)},{label:'مصدر الحدث',value:row.origin==='supplier_payment_correction'?'تصحيح قيد غير نقدي':row.origin==='supplier_refund'?'استرداد فعلي من المورد':row.origin==='supplier_payment'?'قيد دفعة مورد':row.origin==='initial'?'الدفعة عند الإصدار':row.origin==='collection'?'دفعة لاحقة':'غير موثق أو غير منطبق'},
      {label:'رقم الفاتورة',value:label(row.invoiceNumber)},{label:'معرّف الفاتورة',value:label(row.supplierInvoiceId||row.saleId)},
      ...(row.source.startsWith('supplier')?[{label:'المورد المسجل',value:label(row.supplierName)},{label:'رقم فاتورة المورد',value:label(row.vendorInvoiceNumber)}]:[]),
      ...(row.businessDate?[{label:'تاريخ الحدث الفعلي / التصحيح',value:row.businessDate}]:[]),...(row.reason?[{label:'السبب',value:row.reason}]:[]),...(row.originalPaymentId?[{label:'معرّف القيد الأصلي',value:row.originalPaymentId}]:[]),
      {label:'رقم إشعار الإرجاع',value:label(row.creditNumber)},{label:'معرّف إشعار الإرجاع',value:label(row.creditNoteId)},
      {label:'معرّف المنشئ',value:label(row.createdBy)},{label:'معرّف الحدث',value:row.documentId},
    ]}/>
    {!!paymentId&&<Button text="فتح مستند دفعة المورد المرتبط" onPress={()=>router.push({pathname:'/procurement',params:{paymentId}})} secondary/>}
    {!!correction&&<Button text={correction.kind==='refund'?'فتح مستند الاسترداد الفعلي':'فتح مستند تصحيح القيد'} onPress={()=>router.push({pathname:'/procurement',params:correction.kind==='refund'?{supplierRefundId:correction.id}:{paymentCorrectionId:correction.id}})} secondary/>}
  </>;
}
const styles=StyleSheet.create({
  screen:{flex:1,backgroundColor:'#eef3f8'}, header:{paddingHorizontal:12,paddingBottom:8},content:{paddingHorizontal:12,paddingBottom:24,gap:12,width:'100%',maxWidth:1060,alignSelf:'center'},
  intro:{color:'#43516a',textAlign:'right',fontSize:13,lineHeight:22},card:{backgroundColor:'#fff',padding:12,borderColor:'#d8e0eb',borderRadius:10,borderWidth:1,gap:9},
  heading:{fontSize:15,fontWeight:'800',color:'#17344f',textAlign:'right'},hint:{fontSize:12,lineHeight:20,color:'#586b7c',textAlign:'right'},count:{fontSize:13,fontWeight:'800',textAlign:'right',color:'#183551',lineHeight:22},warning:{color:'#815300',fontSize:12,textAlign:'right',lineHeight:21,backgroundColor:'#fff8e9',padding:8,borderRadius:6},error:{color:'#a52b23',fontWeight:'700',textAlign:'right',lineHeight:21},
  rangeLine:{flexDirection:'row-reverse',gap:10,alignItems:'center',flexWrap:'wrap'},dateRange:{color:'#183551',fontSize:12,fontWeight:'800',writingDirection:'ltr'},dateInput:{textAlign:'center',writingDirection:'ltr'},
  fieldRow:{flexDirection:'row-reverse',gap:8},field:{flex:1,minWidth:0,gap:4},label:{fontWeight:'700',color:'#17344f',textAlign:'right',fontSize:12},input:{borderColor:'#d8e0eb',borderWidth:1,borderRadius:7,backgroundColor:'#f6f8fc',padding:9,minHeight:44,color:'#172d40',textAlign:'right'},
  button:{backgroundColor:'#246bfd',borderRadius:7,padding:10,minHeight:44,justifyContent:'center',alignItems:'center',borderWidth:1,borderColor:'#246bfd'},buttonSecondary:{backgroundColor:'#fff'},buttonText:{color:'#fff',fontWeight:'800',textAlign:'center'},buttonTextSecondary:{color:'#2464a7'},disabled:{opacity:.5},
  chips:{flexDirection:'row-reverse',gap:6,flexWrap:'wrap'},chip:{paddingHorizontal:9,paddingVertical:8,minHeight:44,justifyContent:'center',backgroundColor:'#f2f5f8',borderColor:'#d8e0eb',borderWidth:1,borderRadius:7},chipActive:{backgroundColor:'#2458a4',borderColor:'#2458a4'},chipText:{fontSize:12,color:'#30485e',textAlign:'center'},chipTextActive:{color:'#fff',fontWeight:'800'},
  summary:{flexDirection:'row-reverse',flexWrap:'wrap',gap:8},summaryCell:{backgroundColor:'#f2f5f8',borderRadius:8,borderWidth:1,borderColor:'#d8e0eb',padding:10,flexBasis:'46%',flexGrow:1,minWidth:120},summaryAmount:{fontSize:17,fontWeight:'900',color:'#183551',textAlign:'right',marginTop:4},
});
