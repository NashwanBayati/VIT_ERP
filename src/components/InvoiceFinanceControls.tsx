import {useEffect,useState} from 'react';
import {Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {salesRepository,type RecentSale} from '../sales/repository';
import type {Tender,FinanceMode} from '../finance/commandClient';
import {confirmRecordAction} from './confirmRecordAction';

const nf=new Intl.NumberFormat('en-US');
const money=(n:number)=>nf.format(n)+' د.ع';
function readAmount(input:string){
  const cleaned=input.replace(/[٠-٩۰-۹]/g,d=>String(d.charCodeAt(0)>0x6ef?d.charCodeAt(0)-0x6f0:d.charCodeAt(0)-0x660)).replace(/[,\s]/g,'');
  return /^\d+$/.test(cleaned)?Number(cleaned):NaN;
}
export function FinanceTenderPicker({value,onChange,disabled=false}:{value:Tender|undefined;onChange:(method:Tender)=>void;disabled?:boolean}){
  return <View style={styles.tenders}>
    {([['cash','نقداً'],['transfer','تحويل بنكي']] as const).map(([method,label])=><Pressable key={method} accessibilityRole="radio" accessibilityState={{checked:value===method,disabled}} disabled={disabled}
      onPress={()=>onChange(method)} style={[styles.chip,value===method&&styles.chipActive]}>
      <Text style={[styles.chipText,value===method&&styles.chipTextActive]}>{label}</Text></Pressable>)}
  </View>;
}
export function InvoiceFinanceControls({companyId,userId,sale,isAdmin,disabled,onChanged}:{
  companyId:string;userId:string;sale:RecentSale;isAdmin:boolean;disabled?:boolean;onChanged:()=>void;
}){
  const [mode,setMode]=useState<FinanceMode|null>(null);
  const [showReturn,setShowReturn]=useState(false);
  const [reason,setReason]=useState('');
  const [amount,setAmount]=useState('');
  const [tender,setTender]=useState<Tender|undefined>(undefined);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  useEffect(()=>{let active=true;salesRepository().financeMode(companyId).then(value=>{if(active)setMode(value);}).catch(()=>undefined);return()=>{active=false;};},[companyId]);
  const committed=async(action:()=>Promise<void>,success:string)=>{
    if(disabled||busy)return;
    setBusy(true);setMessage('');
    try {await action();setMessage(success);setAmount('');setReason('');setShowReturn(false);onChanged();}
    catch(error){setMessage(error instanceof Error?error.message:'تعذر تأكيد العملية.');}
    finally{setBusy(false);}
  };
  const credit=sale.creditNote;
  const refundRemaining=credit?credit.refundDue-credit.refundedAmount:0;
  if(sale.status!=='posted'&&sale.status!=='returned')return null;
  return <View style={styles.card}>
    <Text style={styles.title}>المرتجع والتسوية المالية</Text>
    {sale.status==='returned'?(credit?<><Text style={styles.row}>مستند الإرجاع: {credit.creditNumber}</Text>
      <Text style={styles.row}>إلغاء الدين: {money(credit.receivableCancelled)}</Text>
      <Text style={styles.row}>المبلغ الواجب رده: {money(credit.refundDue)}</Text>
      <Text style={styles.row}>المبلغ الموثق أنه رد فعلياً: {money(credit.refundedAmount)}</Text>
      <Text style={styles.row}>المتبقي للرد: {money(refundRemaining)}</Text>
      {refundRemaining>0&&isAdmin&&mode==='server-v2'&&<>
        <Text style={styles.hint}>سجّل فقط مبلغاً تم رده فعلياً للعميل؛ هذا الإجراء لا يحوّل الأموال.</Text>
        <FinanceTenderPicker value={tender} onChange={setTender} disabled={disabled||busy}/>
        <TextInput value={amount} onChangeText={setAmount} editable={!disabled&&!busy} keyboardType="number-pad" placeholder="مبلغ الرد الفعلي" style={styles.input}/>
        <TextInput value={reason} onChangeText={setReason} editable={!disabled&&!busy} placeholder="سبب الرد / المرجع" maxLength={300} style={styles.input}/>
        <Pressable accessibilityRole="button" disabled={disabled||busy||!tender||!Number.isSafeInteger(readAmount(amount))||readAmount(amount)<=0||readAmount(amount)>refundRemaining||!reason.trim()}
          onPress={()=>{if(!tender)return;const method=tender;confirmRecordAction('تسجيل مبلغ ردّ فعلياً',`تؤكد أنك رددت ${money(readAmount(amount))} ${method==='cash'?'نقداً':'بتحويل'} إلى العميل. لن يحول التطبيق أي مال.`,()=>void committed(()=>salesRepository().recordRefund(companyId,userId,sale.id,readAmount(amount),method,undefined,reason),'تم تأكيد تسجيل مبلغ الرد.'));}}
          style={[styles.button,(disabled||busy||!tender||!Number.isSafeInteger(readAmount(amount))||readAmount(amount)<=0||readAmount(amount)>refundRemaining||!reason.trim())&&styles.buttonDisabled]}><Text style={styles.buttonText}>تسجيل رد المبلغ</Text></Pressable>
      </>}
      </>:<Text style={styles.hint}>هذه فاتورة مرتجعة قديمة بدون مستند إرجاع وتسوية موثوق. لا نفترض أن المبلغ دُفع للعميل؛ يلزم تدقيق يدوي.</Text>)
      :isAdmin?(mode==='server-v2'?<>
        {!showReturn?<Pressable accessibilityRole="button" disabled={disabled||busy} style={styles.button} onPress={()=>setShowReturn(true)}><Text style={styles.buttonText}>إرجاع الفاتورة</Text></Pressable>:<>
          <TextInput value={reason} onChangeText={setReason} editable={!disabled&&!busy} placeholder="سبب إرجاع الفاتورة" maxLength={300} style={styles.input}/>
          <Text style={styles.hint}>ستصدر مذكرة إرجاع ويُعاد المخزون، ويُلغى المتبقي من الدين. أي مبلغ مدفوع يبقى واجب الرد؛ لا يُسجل أنه خرج من الصندوق.</Text>
          <Pressable accessibilityRole="button" disabled={disabled||busy||!reason.trim()} style={[styles.button,!reason.trim()&&styles.buttonDisabled]}
            onPress={()=>confirmRecordAction('تأكيد إرجاع الفاتورة',`إلغاء الدين: ${money(sale.remainingAmount)}، المبلغ الواجب رده: ${money(sale.paidAmount)}. لن يُصرف المال تلقائياً.`,()=>void committed(()=>salesRepository().returnSale(companyId,userId,sale.id,reason),'تم إصدار مستند الإرجاع. تحقق من حالة الرد.'))}>
            <Text style={styles.buttonText}>تأكيد إصدار مستند الإرجاع</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{setShowReturn(false);setReason('');}}><Text style={styles.cancel}>إلغاء</Text></Pressable>
        </>}
      </>:<Text style={styles.hint}>الإرجاع الجديد متوقف لحين تفعيل المعاملات المالية الآمنة للشركة.</Text>):<Text style={styles.hint}>إرجاع الفواتير ورد المبالغ من صلاحية المالك أو المدير.</Text>}
    {!!message&&<Text style={styles.hint}>{message}</Text>}
  </View>;
}
const styles=StyleSheet.create({card:{borderWidth:1,borderColor:'#D6E0EB',backgroundColor:'#FFF',borderRadius:12,padding:12,marginTop:8,gap:8},title:{fontSize:16,fontWeight:'800',color:'#203E5E',textAlign:'right'},row:{textAlign:'right',color:'#334155',fontSize:13},hint:{color:'#7C4A03',textAlign:'right',lineHeight:20,fontSize:12},tenders:{flexDirection:'row-reverse',gap:6,flexWrap:'wrap'},chip:{padding:10,borderWidth:1,borderColor:'#C9D7E6',borderRadius:8,minHeight:44},chipActive:{backgroundColor:'#E7F0FF',borderColor:'#246BFD'},chipText:{color:'#334155',fontWeight:'600'},chipTextActive:{color:'#165BC4'},input:{padding:11,borderWidth:1,borderColor:'#CBD5E1',borderRadius:8,textAlign:'right',minHeight:44},button:{backgroundColor:'#925500',padding:12,borderRadius:8,alignItems:'center',minHeight:44},buttonDisabled:{opacity:0.45},buttonText:{color:'#FFF',fontWeight:'700'},cancel:{textAlign:'right',color:'#165BC4',padding:8}});
