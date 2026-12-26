import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { invoiceCsvDefaultRange, validateSalesCsvRange, type SalesCsvResult } from './salesCsv';
import { downloadPreparedSalesCsv, exportCompanySalesCsv } from './salesCsvExport';

export function InvoiceCsvExport({ companyId, disabled }: { companyId: string; disabled?: boolean }) {
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const [expanded, setExpanded] = useState(false);
  const [range, setRange] = useState(() => invoiceCsvDefaultRange());
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState<SalesCsvResult | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const prepare = () => {
    if (busy || disabled) return;
    setPrepared(null); setMessage(null); setError(false);
    let checked;
    try { checked = validateSalesCsvRange(range.from, range.to); }
    catch (failure) { setError(true); setMessage(failure instanceof Error ? failure.message : 'راجع التاريخين.'); return; }
    setBusy(true);
    void exportCompanySalesCsv(companyId, checked, () => active.current).then(result => {
      if (!active.current) return;
      setPrepared(result); setMessage(`جُهّز ملف CSV لـ ${result.count} فاتورة في الفترة المختارة.${result.undated ? ` يوجد ${result.undated} سجل بلا تاريخ صالح لم يُدرج.` : ''}`);
    })
      .catch((failure: unknown) => { if (!active.current) return; setError(true); setMessage(failure instanceof Error && /[\u0600-\u06ff]/u.test(failure.message) ? failure.message : 'تعذر التصدير الكامل. تحقق من الاتصال والصلاحيات. لم يُنشأ ملف جزئي.'); })
      .finally(() => { if (active.current) setBusy(false); });
  };
  const changeDate = (key: 'from' | 'to', value: string) => {
    setPrepared(null); setMessage(null); setError(false);
    setRange(current => ({ ...current, [key]: value }));
  };
  const download = () => {
    if (!prepared || disabled || busy) return;
    try {
      downloadPreparedSalesCsv(prepared);
      setPrepared(null); setError(false); setMessage('تم طلب تنزيل الملف. تحقق من التنزيلات في المتصفح.');
    } catch { setError(true); setMessage('تعذر فتح تنزيل الملف. أعد المحاولة.'); }
  };
  if (Platform.OS !== 'web') return <Text style={styles.hint}>تصدير CSV حسب الفترة متاح في نسخة الويب.</Text>;
  return <View style={styles.panel}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded, disabled: busy || !!disabled }} disabled={busy || disabled} onPress={() => { setExpanded(value => !value); setPrepared(null); setMessage(null); setError(false); }} style={styles.toggle}><Text style={styles.toggleText}>تصدير الفواتير CSV حسب الفترة</Text></Pressable>
    {expanded && <>
      <Text style={styles.hint}>حدد فترة الفواتير. يقرأ التصدير كل سجلات الشركة المتاحة من الخادم، وليس الجدول الأخير فقط. الفواتير المرتجعة والملغاة موسومة ولا تظهر كرصيد قابل للتحصيل.</Text>
      <View style={styles.row}>
        <View style={styles.field}><Text style={styles.label}>من تاريخ</Text><TextInput accessibilityLabel="تاريخ بداية التصدير" value={range.from} onChangeText={from => changeDate('from', from)} editable={!busy} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} /></View>
        <View style={styles.field}><Text style={styles.label}>إلى تاريخ</Text><TextInput accessibilityLabel="تاريخ نهاية التصدير" value={range.to} onChangeText={to => changeDate('to', to)} editable={!busy} placeholder="YYYY-MM-DD" autoCapitalize="none" style={styles.input} /></View>
      </View>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || !!disabled }} disabled={busy || disabled} onPress={prepare} style={[styles.button, (busy || disabled) && styles.disabled]}><Text style={styles.buttonText}>{busy ? 'جارٍ قراءة جميع صفحات الفواتير…' : 'تجهيز CSV للفترة'}</Text></Pressable>
      {!!prepared && <Pressable accessibilityRole="button" accessibilityState={{ disabled: !!disabled || busy }} disabled={disabled || busy} onPress={download} style={styles.button}><Text style={styles.buttonText}>تنزيل الملف ({prepared.count} فاتورة)</Text></Pressable>}
      {!!message && <Text accessibilityRole="alert" style={[styles.hint, error && styles.error]}>{message}</Text>}
    </>}
  </View>;
}
const styles = StyleSheet.create({
  panel: { padding: 10, borderColor: '#d8e0eb', borderWidth: 1, borderRadius: 9, backgroundColor: '#f5f8fc', gap: 8, marginTop: 10 },
  toggle: { justifyContent: 'center', minHeight: 44 }, toggleText: { color: '#2464a7', fontWeight: '800', textAlign: 'right' },
  hint: { color: '#586b7c', fontSize: 12, lineHeight: 20, textAlign: 'right' },
  row: { flexDirection: 'row-reverse', gap: 8 }, field: { flex: 1, minWidth: 0, gap: 4 }, label: { fontWeight: '700', color: '#183551', textAlign: 'right' },
  input: { padding: 9, borderColor: '#d8e0eb', borderWidth: 1, borderRadius: 7, textAlign: 'center', color: '#172d40', backgroundColor: '#fff', minHeight: 44 },
  button: { minHeight: 44, backgroundColor: '#246BFD', borderRadius: 7, alignItems: 'center', justifyContent: 'center', padding: 9 },
  buttonText: { color: '#fff', fontWeight: '800', textAlign: 'center' }, disabled: { opacity: 0.6 }, error: { color: '#9b370c', fontWeight: '700' },
});
