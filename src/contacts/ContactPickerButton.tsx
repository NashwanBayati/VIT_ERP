import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { ContactFileImportButton } from './ContactFileImportButton';
import { canPickDeviceContact, pickDeviceContact, requestContactReadPermissionAndPick } from './deviceContactPicker';
import { contactValues, initialPhoneChoice, overwritesContact, type ContactCandidate, type ContactPickResult,
  type ContactValues, type PhoneChoice } from './contactModel';
import { ErpIcon } from '../components/ErpIcon';

export function ContactPickerButton({ currentName, currentPhone, disabled = false, onApply, phoneNote }: {
  currentName?: string; currentPhone?: string; disabled?: boolean;
  onApply: (values: ContactValues) => void; phoneNote?: string;
}) {
  const supported = canPickDeviceContact();
  const [candidate, setCandidate] = useState<ContactCandidate | null>(null);
  const [choice, setChoice] = useState<PhoneChoice>(undefined);
  const [busy, setBusy] = useState(false);
  const [resultKind, setResultKind] = useState<ContactPickResult['kind'] | null>(null);
  const running = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const onResult = (result: ContactPickResult) => {
    if (!mounted.current) return;
    setResultKind(result.kind);
    if (result.kind === 'selected') {
      setCandidate(result.contact); setChoice(initialPhoneChoice(result.contact));
    } else {
      setCandidate(null); setChoice(undefined);
    }
  };
  const open = (requestPermission = false) => {
    if (disabled || running.current) return;
    running.current = true; setBusy(true); setCandidate(null); setResultKind(null);
    // Call select directly, synchronously, from the user gesture on web.
    const action = requestPermission ? requestContactReadPermissionAndPick() : pickDeviceContact();
    void action.then(onResult, () => onResult({ kind: 'error' })).finally(() => {
      running.current = false;
      if (mounted.current) setBusy(false);
    });
  };
  const values = candidate ? contactValues(candidate, choice) : null;
  const cancel = () => { setCandidate(null); setChoice(undefined); setResultKind(null); };
  const apply = () => {
    if (!values || disabled || busy) return;
    onApply(values); cancel();
  };
  const message = resultKind === 'denied' ? 'لم يُسمح بقراءة جهة الاتصال. يمكنك إدخال الاسم والرقم يدوياً.'
    : resultKind === 'unsupported' ? 'هذا المتصفح لا يدعم فتح جهات الاتصال مباشرة.'
    : resultKind === 'invalid' ? 'لم نجد اسماً أو رقماً صالحاً، أو الملف ليس جهة اتصال واحدة. أدخل البيانات يدوياً.'
    : resultKind === 'error' ? 'تعذر فتح جهة الاتصال. جرّب مجدداً أو أدخل البيانات يدوياً.'
    : null;

  return <View style={styles.wrap}>
    <View style={styles.actions}>
      {supported && <Pressable accessibilityRole="button" accessibilityLabel="اختيار من جهات اتصال الهاتف"
        accessibilityState={{ disabled: disabled || busy }} aria-disabled={disabled || busy}
        disabled={disabled || busy} style={[styles.pick, (disabled || busy) && styles.disabled]}
        onPress={() => open()}>
        <ErpIcon name="users" size={18} color="#165BC4" />
        <Text style={styles.pickText}>{busy ? 'جارٍ فتح جهات الاتصال...' : 'من جهات الاتصال'}</Text>
      </Pressable>}
      {Platform.OS === 'web' && !supported && <ContactFileImportButton disabled={disabled || busy} onResult={onResult} />}
    </View>
    {!supported && <Text style={styles.hint}>فتح الأسماء مباشرة غير متاح على هذا المتصفح. اكتب الاسم والرقم، أو احفظ جهة اتصال واحدة من هاتفك كملف .vcf ثم اخترها هنا.</Text>}
    {supported && <Text style={styles.hint}>تُستخدم جهة واحدة تختارها لتعبئة الاسم والرقم فقط، ولا تُحفظ إلا عند حفظ النموذج.</Text>}
    {message && <Text accessibilityRole="alert" style={styles.hint}>{message}</Text>}
    {resultKind === 'permission-required' && <View style={styles.preview}>
      <Text style={styles.hint}>يتطلب النظام إذن قراءة جهات الاتصال للوصول إلى الاسم والرقم المحددين. نحن لا نقرأ القائمة كاملة ولا نعدّلها. اختر السماح أو اكتب البيانات يدوياً.</Text>
      <Pressable accessibilityRole="button" disabled={disabled || busy} onPress={() => open(true)} style={styles.pick}>
        <Text style={styles.pickText}>السماح بالقراءة ثم اختيار جهة</Text>
      </Pressable>
    </View>}
    {candidate && <View style={styles.preview} accessibilityLabel="مراجعة جهة الاتصال المحددة">
      <Text style={styles.title}>مراجعة جهة الاتصال</Text>
      {!!candidate.name && <Text selectable style={styles.name}>{candidate.name}</Text>}
      {candidate.phones.length > 1 && <Text style={styles.hint}>اختر رقم الهاتف المطلوب (لا نختار رقماً تلقائياً).</Text>}
      {candidate.phones.map(phone => <Pressable key={phone.number} accessibilityRole="radio"
        accessibilityLabel={phone.number} accessibilityState={{ checked: choice === phone.number, disabled }}
        aria-checked={choice === phone.number} disabled={disabled} onPress={() => setChoice(phone.number)}
        style={[styles.phone, choice === phone.number && styles.phoneActive]}>
        <Text style={styles.radio}>{choice === phone.number ? '◉' : '○'}</Text>
        <Text style={styles.number}>{phone.number}</Text>
        {!!phone.label && <Text style={styles.hint}>{phone.label}</Text>}
      </Pressable>)}
      {!!candidate.name && candidate.phones.length > 0 && <Pressable accessibilityRole="radio"
        accessibilityState={{ checked: choice === null, disabled }} aria-checked={choice === null}
        disabled={disabled} onPress={() => setChoice(null)}
        style={[styles.phone, choice === null && styles.phoneActive]}>
        <Text style={styles.radio}>{choice === null ? '◉' : '○'}</Text>
        <Text style={styles.pickText}>استخدام الاسم فقط (الإبقاء على الرقم الحالي)</Text>
      </Pressable>}
      {phoneNote && choice && <Text style={styles.hint}>{phoneNote}</Text>}
      {!!values && overwritesContact({ name: currentName, phone: currentPhone }, values) && (
        <Text style={styles.warning}>سيتم استبدال الحقول المعبأة بالبيانات المختارة عند تأكيدك. لا يتغير أي سجل قبل الحفظ.</Text>
      )}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" disabled={!values || disabled || busy}
          onPress={apply} style={[styles.apply, (!values || disabled || busy) && styles.disabled]}>
          <Text style={styles.applyText}>استخدام البيانات</Text>
        </Pressable>
        <Pressable accessibilityRole="button" onPress={cancel} style={styles.pick}>
          <Text style={styles.pickText}>إلغاء</Text>
        </Pressable>
      </View>
    </View>}
  </View>;
}

const styles = StyleSheet.create({
  wrap: { marginVertical: 9, gap: 7 },
  actions: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  pick: { minHeight: 44, paddingHorizontal: 13, paddingVertical: 9, borderRadius: 9, flexDirection: 'row-reverse',
    justifyContent: 'center', alignItems: 'center', gap: 8, backgroundColor: '#F1F6FE', borderWidth: 1, borderColor: '#D4E1F2' },
  pickText: { color: '#165BC4', fontSize: 13, fontWeight: '800', textAlign: 'right', flexShrink: 1 },
  hint: { color: '#63788D', fontSize: 12, textAlign: 'right', lineHeight: 19, writingDirection: 'rtl' },
  preview: { borderWidth: 1, borderColor: '#CADBF1', borderRadius: 11, padding: 12, backgroundColor: '#F7FAFF', gap: 8 },
  title: { fontWeight: '900', color: '#17344F', fontSize: 15, textAlign: 'right' },
  name: { color: '#17344F', fontWeight: '800', fontSize: 16, textAlign: 'right' },
  phone: { minHeight: 44, backgroundColor: '#FFF', borderWidth: 1, borderColor: '#DCE5F0', borderRadius: 8,
    flexDirection: 'row-reverse', alignItems: 'center', gap: 8, padding: 10 },
  phoneActive: { backgroundColor: '#E7F0FF', borderColor: '#246BFD' },
  radio: { color: '#165BC4', fontSize: 17 },
  number: { color: '#20384E', fontSize: 15, fontWeight: '700', writingDirection: 'ltr', flex: 1, textAlign: 'right' },
  warning: { color: '#936011', backgroundColor: '#FFF3D9', borderRadius: 8, padding: 8, textAlign: 'right', lineHeight: 19, fontSize: 12 },
  apply: { backgroundColor: '#246BFD', paddingHorizontal: 14, minHeight: 44, borderRadius: 9, justifyContent: 'center', alignItems: 'center' },
  applyText: { color: '#fff', fontWeight: '900', fontSize: 13 },
  disabled: { opacity: 0.5 },
});
