import {useEffect,useRef,useState} from 'react';
import {Pressable,ScrollView,StyleSheet,Text,TextInput,View} from 'react-native';
import {router,useLocalSearchParams} from 'expo-router';
import {isCompanyAdmin,useCompanySession} from '../session/CompanySession';
import {salesRepository} from '../sales/repository';
import {masterDataRepository} from '../masterData/repository';
import {productRepository} from '../products/repository';
import {FinanceCommandError,type StockObservation} from '../finance/commandClient';
import {ErpMaskHeader} from '../components/ErpMask';
import {confirmRecordAction} from '../components/confirmRecordAction';
import {requestWorkspaceNavigation,useWorkspaceDraftGuard} from '../components/useWorkspaceDraftGuard';
import {BarcodeInput} from '../barcode/BarcodeInput';
import {getStockOperation,loadStockOperations,observeStock,submitStockOperation,type StockOperationRecord} from './stockOperationRepository';
type Choice={id:string;name:string};
function Button({label,action,disabled=false}:{label:string;action:()=>void;disabled?:boolean}){return <Pressable accessibilityRole="button" disabled={disabled} onPress={action} style={[styles.button,disabled&&styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;}
function amount(raw:string){const s=raw.trim().replace(/[٠-٩۰-۹]/g,d=>String(d.charCodeAt(0)-(d.charCodeAt(0)>=0x6f0?0x6f0:0x660)));return /^\d+$/.test(s)&&Number.isSafeInteger(Number(s))?Number(s):NaN;}
function Picker({companyId,kind,selected,onSelect,disabled,label}:{companyId:string;kind:'product'|'warehouse';selected:Choice|null;onSelect:(choice:Choice)=>void;disabled:boolean;label:string}){
  const [term,setTerm]=useState(''),[results,setResults]=useState<Choice[]>([]),[message,setMessage]=useState(''),[searching,setSearching]=useState(false);
  const search=async()=>{if(searching||disabled||!term.trim())return;setSearching(true);setMessage('');try{
    const result=kind==='product'?await productRepository().searchDirect(companyId,term):await masterDataRepository().searchDirect(companyId,'warehouses',term);
    const choices=result.records.flatMap(row=>'input' in row?row.input.status==='active'&&row.input.itemType!=='service'?[{id:row.id,name:row.input.name}]:[]:row.values.status==='active'&&typeof row.values.name==='string'&&row.values.name.trim()?[{id:row.id,name:row.values.name}]:[]);
    setResults(choices);if(!choices.length)setMessage('ماكو نتائج نشطة.');else if(result.limited)setMessage('نتائج محدودة؛ ضيّق البحث.');
  }catch{setMessage('تعذر البحث من الخادم.');}finally{setSearching(false);}};
  return <View style={styles.section}><Text style={styles.label}>{label}: {selected?.name??'لم يتم الاختيار'}</Text>
    <TextInput accessibilityLabel={`بحث ${label}`} value={term} onChangeText={setTerm} editable={!disabled&&!searching} placeholder={kind==='product'?'اسم أو رقم أو باركود':'اسم أو رمز المخزن'} style={styles.input} onSubmitEditing={()=>void search()}/>
    <Button label="بحث مباشر" action={()=>void search()} disabled={disabled||searching||!term.trim()}/>
    {!!message&&<Text style={styles.note}>{message}</Text>}{results.map(choice=><Button key={choice.id} label={choice.name} disabled={disabled||searching} action={()=>{onSelect(choice);setResults([]);}}/>)}
  </View>;
}
function StockDetail({record:selected}:{record:StockOperationRecord}){return <><Text style={styles.label}>{selected.type==='transfer'?'تحويل مخزون':'جرد مخزون'} — {selected.id}</Text><Text style={styles.note}>{selected.createdAt?.toLocaleString('ar-IQ')} · {selected.createdBy}</Text><Text style={styles.note}>السبب: {selected.reason}</Text>{selected.type==='transfer'?<><Text style={styles.label}>من {selected.fromWarehouseName} إلى {selected.toWarehouseName}</Text>{selected.items?.map((row,i)=><Text key={i} style={styles.note}>{row.productName}: {row.quantity} · المصدر قبل {row.fromBefore} / بعد {row.fromAfter} · المستلم قبل {row.toBefore} / بعد {row.toAfter}</Text>)}</>:<Text style={styles.note}>{selected.productName} · {selected.warehouseName}: قبل {selected.beforeQuantity} / بعد {selected.afterQuantity} / الفرق {selected.delta}</Text>}</>;}
function ReadOnlyStockReference({companyId,id}:{companyId:string;id:string}){
 const [record,setRecord]=useState<StockOperationRecord|null>(null),[error,setError]=useState('');
 useEffect(()=>{let active=true;void getStockOperation(companyId,id).then(value=>{if(active)setRecord(value);}).catch(failure=>{if(active)setError(failure instanceof Error?failure.message:'تعذر قراءة المستند.');});return()=>{active=false;};},[companyId,id]);
 return <ScrollView contentContainerStyle={styles.container}><ErpMaskHeader title="مرجع حركة المخزون (قراءة فقط)" actions={[]}/>{error?<Text accessibilityRole="alert" style={styles.note}>{error}</Text>:record?<View style={styles.section}><StockDetail record={record}/></View>:<Text style={styles.note}>جارٍ قراءة المستند…</Text>}</ScrollView>;
}
export function StockOperationsScreen(){const session=useCompanySession(),{operationId}=useLocalSearchParams<{operationId?:string}>();const scope=session.companyId+':'+session.user.uid;
 if(operationId!==undefined){if(!isCompanyAdmin(session)||typeof operationId!=='string'||! /^[A-Za-z0-9_-]{16,150}$/.test(operationId))return <View style={styles.container}><Text style={styles.note}>مرجع غير صالح أو غير مسموح.</Text></View>;return <ReadOnlyStockReference key={scope+':'+operationId} companyId={session.companyId} id={operationId}/>;}
 return <ScopedStockOperations key={scope}/>;
}
function ScopedStockOperations(){
  const session=useCompanySession(),{companyId}=session,admin=isCompanyAdmin(session);
  const [mode,setMode]=useState<'list'|'transfer'|'count'>('list'),[gate,setGate]=useState<'loading'|'ready'|'closed'|'error'>('loading');
  const [rows,setRows]=useState<StockOperationRecord[]>([]),[next,setNext]=useState<string|undefined>(),[selected,setSelected]=useState<StockOperationRecord|null>(null),[lookup,setLookup]=useState('');
  const [product,setProduct]=useState<Choice|null>(null),[source,setSource]=useState<Choice|null>(null),[target,setTarget]=useState<Choice|null>(null),[observed,setObserved]=useState<StockObservation|null>(null),[quantity,setQuantity]=useState(''),[reason,setReason]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false);
  const guard=useRef(false);const requestIdRef=useRef<string|null>(null);const generation=useRef(0);const [refresh,setRefresh]=useState(0);
  useEffect(()=>{let active=true;if(admin)void salesRepository().financeMode(companyId).then(value=>{if(active)setGate(value==='server-v2'?'ready':'closed');}).catch(()=>{if(active)setGate('error');});return()=>{active=false;};},[admin,companyId,refresh]);
  useEffect(()=>{let active=true;if(admin&&gate==='ready')void loadStockOperations(companyId).then(page=>{if(active){setRows(page.records);setNext(page.next);}}).catch(()=>{if(active)setMessage('تعذر تحميل سجلات المخزون.');});return()=>{active=false;};},[admin,companyId,gate,refresh]);

  const clear=()=>{requestIdRef.current=null;generation.current++;setProduct(null);setSource(null);setTarget(null);setObserved(null);setQuantity('');setReason('');setUncertain(false);setMode('list');};
  useWorkspaceDraftGuard(mode!=='list',busy,clear);
  const change=(setter:(c:Choice)=>void)=>(choice:Choice)=>{generation.current++;setObserved(null);setter(choice);};
  const read=async()=>{if(guard.current||!source||!product)return;guard.current=true;setBusy(true);setMessage('');const g=generation.current;try{const result=await observeStock(companyId,source.id,product.id);if(g===generation.current)setObserved(result);}catch{if(g===generation.current){setObserved(null);setMessage('تعذر تأكيد الرصيد الحالي من الخادم.');}}finally{guard.current=false;setBusy(false);}};
  const n=amount(quantity),valid=!!product&&!!source&&Number.isSafeInteger(n)&&!!reason.trim()&&(mode==='transfer'?n>0&&!!target&&source.id!==target.id:!!observed&&n>=0);
  const submit=async()=>{if(!valid||guard.current||!source||!product)return;guard.current=true;setBusy(true);setMessage('');try{
    const requestId=requestIdRef.current??(requestIdRef.current=salesRepository().newFinanceRequestId(companyId));
    const payload=mode==='transfer'?{kind:'transferStock' as const,fromWarehouseId:source.id,toWarehouseId:target!.id,items:[{productId:product.id,quantity:n}],reason}:{kind:'countStock' as const,warehouseId:source.id,productId:product.id,expectedQuantity:observed!.quantity,expectedVersion:observed!.version,countedQuantity:n,reason};
    const result=await submitStockOperation(companyId,requestId,payload);clear();setRefresh(v=>v+1);setMessage('تم تأكيد مستند المخزون: '+result.operationId);
    try{setSelected(await getStockOperation(companyId,result.operationId));}catch{setMessage('تم تأكيد العملية. ابحث عن المستند برقم '+result.operationId+'؛ لا تعِد الإرسال.');}
  }catch(error){setMessage(error instanceof Error?error.message:'تعذر تأكيد العملية.');if(!(error instanceof FinanceCommandError)||error.uncertain){if(error instanceof FinanceCommandError&&error.requestId)requestIdRef.current=error.requestId;setUncertain(true);}else if(!uncertain){requestIdRef.current=null;if(mode==='count'){setObserved(null);setQuantity('');}}}finally{guard.current=false;setBusy(false);}};
  const lookupRecord=async()=>{if(guard.current)return;guard.current=true;setBusy(true);try{setSelected(await getStockOperation(companyId,lookup.trim()));setMessage('');}catch(error){setMessage(error instanceof Error?error.message:'تعذر العثور على المستند.');}finally{guard.current=false;setBusy(false);}};
  const loadMore=async()=>{if(!next||guard.current)return;guard.current=true;setBusy(true);try{const page=await loadStockOperations(companyId,next);setRows(old=>[...old,...page.records]);setNext(page.next);}catch{setMessage('تعذر تحميل الصفحة.');}finally{guard.current=false;setBusy(false);}};
  const locked=busy||uncertain;
  return <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
    <ErpMaskHeader title="تحويل وجرد المخزون" actions={[{key:'back',label:'الأرصدة',disabled:busy,onPress:()=>requestWorkspaceNavigation(()=>router.push('/sales?view=stock'))},{key:'refresh',disabled:busy||mode!=='list',onPress:()=>setRefresh(v=>v+1)}]}/>
    {!admin?<Text style={styles.note}>هذه العمليات للمالك والمدير فقط.</Text>:gate!=='ready'?<Text style={styles.note}>{gate==='closed'?'غير متاحة حتى تفعيل معاملات الخادم الآمنة لهذه الشركة.':gate==='error'?'تعذر التحقق من إعداد الشركة. حدّث الصفحة.':'جارٍ التحقق من إعداد الشركة…'}</Text>:<>
    {!!message&&<Text accessibilityRole="alert" style={styles.note}>{message}</Text>}
    {mode==='list'?<>
      <Button label="تحويل صنف بين مخزنين" disabled={busy} action={()=>{setSelected(null);setMode('transfer');}}/><Button label="جرد صنف في مخزن" disabled={busy} action={()=>{setSelected(null);setMode('count');}}/>
      <Text style={styles.label}>مستندات المخزون المؤكدة</Text>
      <TextInput value={lookup} onChangeText={setLookup} accessibilityLabel="رقم مستند المخزون" placeholder="رقم المستند" style={styles.input}/><Button label="عرض المستند" action={()=>void lookupRecord()} disabled={busy||!lookup.trim()}/>
      {selected&&<View style={styles.section}><StockDetail record={selected}/><Button label="إغلاق التفاصيل" action={()=>setSelected(null)}/></View>}
      {rows.map(row=><Button key={row.id} label={`${row.type==='transfer'?'تحويل':'جرد'} · ${row.createdAt?.toLocaleDateString('ar-IQ')??''} · ${row.id}`} action={()=>setSelected(row)}/>)}
      {next&&<Button label="تحميل سجلات إضافية" disabled={busy} action={()=>void loadMore()}/>}
    </>:<View style={styles.section}>
      <Text style={styles.label}>{mode==='transfer'?'تحويل مخزون (صنف واحد لكل مستند)':'جرد مخزون (صنف واحد لكل مستند)'}</Text><Text style={styles.note}>مسودة فقط حتى التأكيد. لا يُسجل أي مبلغ مالي.</Text>
      <Picker companyId={companyId} kind="product" selected={product} onSelect={change(setProduct)} disabled={locked} label="الصنف"/>
      <BarcodeInput label="باركود صنف المخزون" disabled={locked} onResolve={async code=>{const result=await productRepository().findByBarcode(companyId,code);if(result.kind!=='known'||result.record.input.status!=='active'||result.record.input.itemType==='service')throw new Error('باركود غير معروف أو غير متاح؛ اختر صنفاً نشطاً.');change(setProduct)({id:result.record.id,name:result.record.input.name});}}/>
      <Picker companyId={companyId} kind="warehouse" selected={source} onSelect={change(setSource)} disabled={locked} label={mode==='transfer'?'المخزن المصدر':'المخزن'}/>
      {mode==='transfer'&&<Picker companyId={companyId} kind="warehouse" selected={target} onSelect={change(setTarget)} disabled={locked} label="المخزن المستلم"/>}
      <Button label="قراءة الرصيد الحالي من الخادم" disabled={locked||!source||!product} action={()=>void read()}/>
      {observed&&<Text style={styles.note}>الرصيد المؤكد عند القراءة: {observed.quantity}{mode==='count'&&Number.isSafeInteger(n)?` · فرق الجرد: ${n-observed.quantity}`:''}</Text>}
      <TextInput value={quantity} onChangeText={setQuantity} editable={!locked} keyboardType="number-pad" accessibilityLabel={mode==='count'?'الكمية الفعلية':'كمية التحويل'} placeholder={mode==='count'?'الكمية الفعلية (صفر مسموح)':'كمية التحويل'} style={styles.input}/>
      <TextInput value={reason} onChangeText={setReason} editable={!locked} maxLength={300} accessibilityLabel="سبب العملية" placeholder="سبب العملية (مطلوب)" style={styles.input}/>
      {uncertain&&<Text style={styles.note}>نتيجة الطلب غير مؤكدة. استخدم مراجعة نفس الطلب؛ لا تغيّر المسودة أو تسجل عملية ثانية.</Text>}
      <Button label={uncertain?'مراجعة نفس الطلب':mode==='transfer'?'تأكيد التحويل':'تأكيد الجرد'} disabled={busy||!valid} action={()=>confirmRecordAction('تأكيد مستند المخزون',uncertain?'سيعاد إرسال نفس الطلب المسجل فقط.':mode==='transfer'?`تحويل ${n} من ${source?.name} إلى ${target?.name} للصنف ${product?.name}.`:`تسجيل جرد ${product?.name} في ${source?.name}: الرصيد ${observed?.quantity}، الفعلي ${n}.`,()=>void submit())}/>
      <Button label="إلغاء المسودة" disabled={busy||uncertain} action={()=>confirmRecordAction('إلغاء المسودة','لن يتم تسجيل أي حركة.',clear)}/>
    </View>}
    </>}
  </ScrollView>;
}
const styles=StyleSheet.create({container:{padding:12,gap:12,backgroundColor:'#F3F6FB'},section:{padding:12,gap:8,borderRadius:12,borderWidth:1,borderColor:'#DBE4EF',backgroundColor:'#fff'},label:{fontWeight:'800',color:'#17344F',textAlign:'right'},note:{textAlign:'right',color:'#334155',lineHeight:22},input:{borderWidth:1,borderColor:'#A7B7C9',borderRadius:8,minHeight:44,padding:10,textAlign:'right',backgroundColor:'#fff',color:'#182E49'},button:{minHeight:44,backgroundColor:'#246BFD',padding:10,borderRadius:8,justifyContent:'center'},buttonText:{color:'#fff',fontWeight:'700',textAlign:'center'},disabled:{opacity:.45}});
