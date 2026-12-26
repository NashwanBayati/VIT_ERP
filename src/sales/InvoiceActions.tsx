import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { isTemporaryInvoice, linkedCreditNote, type InvoiceDocumentRecord, type InvoiceSellerIdentity } from './invoiceDocument';
import { printInvoice, sendInvoiceWhatsApp, shareInvoicePdf } from './invoicePrint';

export function InvoiceActions({ invoice, branding }: { invoice: InvoiceDocumentRecord; branding?: InvoiceSellerIdentity }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const temporary = isTemporaryInvoice(invoice);
  const credit = linkedCreditNote(invoice);
  const run = (action: () => Promise<void>, fallback: string) => {
    if (busy) return;
    setError(null); setBusy(true);
    // Call while still in the user gesture on web so the preview tab opens.
    void action().catch((failure: unknown) => setError(failure instanceof Error && /[\u0600-\u06ff]/u.test(failure.message) ? failure.message : fallback))
      .finally(() => setBusy(false));
  };
  const action = (label: string, handler: () => Promise<void>, color?: string) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy}
      onPress={() => run(handler, 'تعذر تجهيز المستند. تحقق من إعدادات الطباعة أو المشاركة.')}
      style={[styles.button, color ? { backgroundColor: color } : undefined, busy && styles.disabled]}>
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
  return <View style={styles.panel}>
    <Text style={styles.heading}>طباعة ومشاركة المستند</Text>
    {temporary && <Text style={styles.warning}>رقم مؤقت. يمكن معاينة أو طباعة نسخة موسومة كمسودة؛ لا ترسلها كفاتورة نهائية قبل الترحيل.</Text>}
    <View style={styles.actions}>
      {action(Platform.OS === 'web' ? 'معاينة A4 / PDF' : 'طباعة A4', () => printInvoice(invoice, 'a4', branding))}
      {action('وصل 80 مم', () => printInvoice(invoice, '80', branding), '#43516A')}
      {action('وصل 58 مم', () => printInvoice(invoice, '58', branding), '#43516A')}
      {!temporary && Platform.OS !== 'web' && action('مشاركة PDF', () => shareInvoicePdf(invoice, branding), '#5b58b4')}
      {!temporary && action('مشاركة نص عبر واتساب', () => sendInvoiceWhatsApp(invoice, branding), '#167750')}
    </View>
    {credit && <>
      <Text style={styles.heading}>إشعار الإرجاع المرتبط: {credit.creditNumber}</Text>
      <View style={styles.actions}>
        {action('معاينة / طباعة الإرجاع A4', () => printInvoice(invoice, 'a4', branding, 'credit'), '#43516A')}
        {action('وصل إرجاع 80 مم', () => printInvoice(invoice, '80', branding, 'credit'), '#43516A')}
        {action('وصل إرجاع 58 مم', () => printInvoice(invoice, '58', branding, 'credit'), '#43516A')}
        {Platform.OS !== 'web' && action('مشاركة إشعار الإرجاع PDF', () => shareInvoicePdf(invoice, branding, 'credit'), '#5b58b4')}
      </View>
    </>}
    <Text style={styles.hint}>{Platform.OS === 'web' ? 'تفتح المعاينة نافذة مستقلة، ومنها يمكنك الطباعة أو اختيار حفظ كملف PDF. اختر مقاس ورق الطابعة الصحيح.' : 'تُفتح نافذة الطباعة في النظام. اختر طابعة تدعم مقاس الورق المطلوب؛ قد تحتاج إلى إعداد تعريف الطابعة الحرارية.'}</Text>
    {!!error && <Text accessibilityRole="alert" style={styles.warning}>{error}</Text>}
  </View>;
}
const styles = StyleSheet.create({
  panel: { padding: 12, marginTop: 12, backgroundColor: '#f5f8fc', borderColor: '#d8e0eb', borderWidth: 1, borderRadius: 10, gap: 8 },
  heading: { fontWeight: '800', color: '#183551', textAlign: 'right', fontSize: 14 },
  actions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 44, justifyContent: 'center', backgroundColor: '#246BFD', borderRadius: 8, paddingHorizontal: 13, paddingVertical: 9, flexShrink: 1 },
  buttonText: { color: '#fff', fontWeight: '800', textAlign: 'center' },
  disabled: { opacity: 0.6 },
  hint: { color: '#586b7c', fontSize: 11, lineHeight: 19, textAlign: 'right' },
  warning: { color: '#844700', fontSize: 12, fontWeight: '700', textAlign: 'right', lineHeight: 20 },
});
