import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router } from 'expo-router';
import { ErpMaskHeader } from '../components/ErpMask';
import { useCompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import { supportRepository, type SupportMessage } from './repository';

export function SupportScreen() {
  const session = useCompanySession();
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [companyName, setCompanyName] = useState('');
  const [draft, setDraft] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([
      supportRepository().list(session.companyId),
      companyRepository().branding(session.companyId).catch(() => ({ name: '', logoUrl: '' })),
    ]).then(([rows, branding]) => {
      if (!active) return;
      setMessages(rows);
      setCompanyName(branding.name);
      setState('ready');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [session.companyId, attempt]);

  const send = async () => {
    if (busy || !draft.trim()) return;
    setBusy(true); setMessage(null);
    try {
      await supportRepository().send(session.companyId, {
        companyName,
        authorUid: session.user.uid,
        authorName: session.displayName ?? '',
        text: draft,
      });
      setDraft('');
      setAttempt((value) => value + 1);
    } catch {
      setMessage('تعذر إرسال الرسالة. تأكد أن قواعد Firebase الجديدة منشورة وحاول مجدداً.');
    } finally { setBusy(false); }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ErpMaskHeader
          title="🛟 تواصل مع الدعم"
          actions={[
            { key: 'new', label: 'جديد (رسالة)', onPress: () => setDraft('') },
            { key: 'save', label: 'حفظ (إرسال)', disabled: busy || !draft.trim(), onPress: () => void send() },
            { key: 'search', label: 'بحث (تحديث)', onPress: () => setAttempt((v) => v + 1) },
          ]}
          tabs={[
            { label: 'رسائل الدعم', active: true },
            { label: 'ملف الشركة', href: '/profile' },
            { label: 'المبيعات', href: '/sales?view=invoices' },
          ]}
        />
        <Text style={styles.intro}>
          اكتب رسالتك لفريق VIT هنا داخل البرنامج، وسيصلك الرد بنفس المكان.
        </Text>

        {state === 'loading' && <ActivityIndicator color="#246BFD" style={styles.loading} />}
        {state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>تعذر تحميل الرسائل. تحقق من الاتصال أو الصلاحيات.</Text>
            <Pressable accessibilityRole="button" style={styles.secondary}
              onPress={() => { setState('loading'); setAttempt((v) => v + 1); }}>
              <Text style={styles.secondaryText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}
        {state === 'ready' && messages.length === 0 && (
          <Text style={styles.notice}>لا توجد رسائل بعد. اكتب أول رسالة للدعم بالأسفل.</Text>
        )}
        {messages.map((entry) => (
          <View key={entry.id}
            style={[styles.bubble, entry.fromSupport ? styles.bubbleSupport : styles.bubbleCompany]}>
            <Text style={styles.bubbleAuthor}>
              {entry.fromSupport ? '🛟 دعم VIT' : `🏢 ${entry.authorName || companyName || 'الشركة'}`}
            </Text>
            {entry.createdAt && (
              <Text style={styles.bubbleDate}>
                {entry.createdAt.toLocaleString('ar-IQ-u-nu-latn', {
                  timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric',
                  hour: '2-digit', minute: '2-digit',
                })}
              </Text>
            )}
            <Text style={styles.bubbleText}>{entry.text}</Text>
          </View>
        ))}

        <View style={styles.card}>
          <Text style={styles.label}>رسالة جديدة للدعم</Text>
          <TextInput
            accessibilityLabel="رسالة للدعم"
            value={draft}
            onChangeText={setDraft}
            placeholder="اكتب مشكلتك أو سؤالك هنا..."
            placeholderTextColor="#8A94A6"
            multiline
            maxLength={4000}
            style={styles.input}
          />
          {message && <Text style={styles.error}>{message}</Text>}
          <Pressable accessibilityRole="button" disabled={busy || !draft.trim()}
            onPress={() => void send()}
            style={[styles.primary, (busy || !draft.trim()) && styles.disabled]}>
            <Text style={styles.primaryText}>{busy ? 'جارٍ الإرسال...' : 'إرسال للدعم'}</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  content: {
    width: '100%', maxWidth: 720, alignSelf: 'center',
    paddingHorizontal: 20, paddingTop: 24, paddingBottom: 40,
  },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  title: { color: '#14213D', fontSize: 20, fontWeight: '900', textAlign: 'right' },
  intro: { color: '#718096', textAlign: 'right', marginTop: 8, lineHeight: 21 },
  card: {
    backgroundColor: '#FFFFFF', borderRadius: 16, borderColor: '#E8ECF3',
    borderWidth: 1, padding: 16, marginTop: 16,
  },
  notice: {
    color: '#6E5B2C', backgroundColor: '#FFF6E5', borderRadius: 12,
    padding: 12, textAlign: 'right', marginTop: 14, lineHeight: 21,
  },
  bubble: { borderRadius: 16, padding: 14, marginTop: 12, maxWidth: '92%' },
  bubbleCompany: { backgroundColor: '#EEF4FF', alignSelf: 'flex-end' },
  bubbleSupport: { backgroundColor: '#E4F8F1', alignSelf: 'flex-start' },
  bubbleAuthor: { color: '#43516A', fontWeight: '800', textAlign: 'right', fontSize: 11, lineHeight: 18, writingDirection: 'rtl', flexShrink: 1 },
  bubbleDate: { color: '#718096', textAlign: 'right', fontSize: 10, lineHeight: 16, writingDirection: 'rtl', flexShrink: 1 },
  bubbleText: { color: '#14213D', textAlign: 'right', marginTop: 6, lineHeight: 22, fontSize: 14 },
  label: { color: '#14213D', fontWeight: '700', textAlign: 'right', marginBottom: 8 },
  input: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, padding: 12,
    color: '#14213D', textAlign: 'right', fontSize: 14, minHeight: 90,
    textAlignVertical: 'top',
  },
  primary: {
    backgroundColor: '#246BFD', borderRadius: 12, padding: 14,
    alignItems: 'center', marginTop: 14,
  },
  primaryText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  secondary: {
    backgroundColor: '#EEF4FF', borderRadius: 12, padding: 12,
    alignItems: 'center', marginTop: 12,
  },
  secondaryText: { color: '#246BFD', fontWeight: '800' },
  disabled: { opacity: 0.5 },
  error: { color: '#B3261E', textAlign: 'right', marginTop: 10, lineHeight: 20 },
  loading: { marginTop: 28 },
});
