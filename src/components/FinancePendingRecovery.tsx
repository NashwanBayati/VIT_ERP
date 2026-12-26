import {useEffect,useState} from 'react';
import {Pressable,StyleSheet,Text,View} from 'react-native';
import {inspectPendingFinanceRequest,resumePendingFinanceRequest} from '../finance/commandClient';
import type {PendingFinanceRequest} from '../finance/requestJournalModel';
import {confirmRecordAction} from './confirmRecordAction';

const titles:Record<string,string>={sale:'فاتورة بيع',collect:'دفعة عميل',return:'إرجاع فاتورة',refund:'رد مبلغ',stock:'إدخال مخزون',transferStock:'تحويل مخزون',countStock:'جرد مخزون',dueDate:'تاريخ استحقاق',purchaseOrderCreate:'أمر شراء جديد',purchaseOrderUpdate:'تعديل أمر شراء',purchaseOrderApprove:'اعتماد أمر شراء',purchaseOrderCancel:'إلغاء أمر شراء',purchaseOrderClose:'إغلاق أمر شراء',purchaseReceipt:'استلام بضاعة',purchaseReceiptReverse:'عكس استلام',supplierInvoice:'فاتورة مورد',supplierPayment:'دفعة مورد',supplierCredit:'إشعار مورد دائن',supplierRefund:'استرداد من مورد',supplierPaymentCorrection:'تصحيح قيد دفعة مورد'};

export function FinancePendingRecovery({companyId,userId}:{companyId:string;userId:string}){
  const [pending,setPending]=useState<PendingFinanceRequest|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  useEffect(()=>{
    let active=true;
    const load=()=>inspectPendingFinanceRequest(companyId).then(value=>{if(active)setPending(value&&Date.now()-value.createdAt>10000?value:null);}).catch(()=>undefined);
    void load();
    // Only the local request journal is inspected; no network or replay.
    const timer=setInterval(()=>void load(),5000);
    return()=>{active=false;clearInterval(timer);};
  },[companyId,userId]);
  const recover=async()=>{
    if(!pending||busy)return;
    setBusy(true);setMessage('');
    try{
      const result=await resumePendingFinanceRequest(companyId);
      setPending(null);
      setMessage(`تم تأكيد الطلب السابق${typeof (result.creditNumber??result.reversalNumber??result.receiptNumber??result.orderNumber??result.invoiceNumber??result.operationId)==='string'?' — '+String(result.creditNumber??result.reversalNumber??result.receiptNumber??result.orderNumber??result.invoiceNumber??result.operationId):''}. حدّث السجلات ولا تعِد إدخال المعاملة أو المسودة السابقة.`);
    }catch(error){setMessage(error instanceof Error?error.message:'تعذر التأكد من الطلب السابق. لا تنشئ طلباً جديداً.');}
    finally{setBusy(false);}
  };
  if(!pending&&!message)return null;
  return <View style={styles.banner}>
    {pending&&<><Text style={styles.title}>طلب مالي لم تُؤكَّد نتيجته: {titles[pending.command.kind]??'معاملة'}</Text>
      <Text style={styles.note}>راجع الطلب السابق بنفس رقم الطلب، بدون إنشاء نسخة أو تسجيل دفعة ثانية.</Text>
      <Pressable accessibilityRole="button" disabled={busy} onPress={()=>confirmRecordAction('مراجعة الطلب السابق','سيعاد إرسال نفس الطلب المسجل محلياً فقط. الخادم يمنع تكراره. لا تستخدم هذا الزر لعملية جديدة.',()=>void recover())} style={styles.button}>
        <Text style={styles.buttonText}>{busy?'جارٍ التحقق…':'مراجعة نفس الطلب'}</Text>
      </Pressable></>}
    {!!message&&<><Text style={styles.note}>{message}</Text>
      {!pending&&<Pressable accessibilityRole="button" onPress={()=>setMessage('')}><Text style={styles.dismiss}>تم، إغلاق</Text></Pressable>}</>}
  </View>;
}
const styles=StyleSheet.create({banner:{padding:12,borderBottomWidth:1,borderColor:'#DBB86C',backgroundColor:'#FFF6DF',gap:6},title:{fontWeight:'700',color:'#7C4A03',textAlign:'right'},note:{color:'#644B22',textAlign:'right',fontSize:12},button:{alignSelf:'flex-end',backgroundColor:'#925500',borderRadius:8,padding:9},buttonText:{color:'#FFF',fontWeight:'700'},dismiss:{textAlign:'right',fontWeight:'700',color:'#925500'}});
