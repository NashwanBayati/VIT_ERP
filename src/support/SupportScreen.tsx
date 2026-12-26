import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { mergeRows } from '../components/listPagination';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { useCompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import { supportRepository, type SupportMessage, type SupportCursor } from './repository';

export function SupportScreen() {
  const session = useCompanySession();
  return <ScopedSupport key={JSON.stringify([session.companyId, session.user.uid])} />;
}

function ScopedSupport() {
  const session = useCompanySession();
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [next, setNext] = useState<SupportCursor | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const generation = useRef(0);
  const [companyName, setCompanyName] = useState('');
  const [draft, setDraft] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true; generation.current += 1;
    Promise.all([
      supportRepository().list(session.companyId),
      companyRepository().branding(session.companyId).catch(() => ({ name: '', logoUrl: '' })),
    ]).then(([rows, branding]) => {
      if (!active) return;
      setMoreBusy(false);
      setMessages(rows.records); setNext(rows.next);
      setCompanyName(branding.name);
      setState('ready');
    }).catch(() => { if (active) { setMoreBusy(false); setState('error'); } });
    return () => { active = false; generation.current += 1; };
  }, [session.companyId, attempt]);

  const older = async () => {
    if (busy || moreBusy || !next || state !== 'ready') return;
    const request = generation.current; setMoreBusy(true); setMessage(null);
    try {
      const page = await supportRepository().list(session.companyId, next);
      if (request !== generation.current) return;
      setMessages(rows => mergeRows(page.records, rows, row => row.id)); setNext(page.next);
    } catch { if (request === generation.current) setMessage('تعذر تحميل الرسائل الأقدم. حاول مجدداً.'); }
    finally { if (request === generation.current) setMoreBusy(false); }
  };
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

  useWorkspaceDraftGuard(!!draft.trim(), busy, () => { setDraft(''); setMessage(null); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader
          title="🛟 تواصل مع الدعم"
          actions={[
            { key: 'new', label: 'رسالة جديدة', disabled: busy, onPress: () => { if (draft.trim()) confirmRecordAction('رسالة جديدة', 'سيُمسح نص المسودة الحالية.', () => setDraft('')); else setDraft(''); } },
            { key: 'save', label: 'إرسال', disabled: busy || !draft.trim(), onPress: () => void send() },
            { key: 'search', label: 'تحديث', onPress: () => setAttempt((v) => v + 1) },
          ]}
        />
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">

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
        {state === 'ready' && <Text style={styles.intro}>{messages.length} رسالة محمّلة{next ? ' — توجد رسائل أقدم.' : ''}</Text>}
        {!!next && state === 'ready' && <Pressable accessibilityRole="button" disabled={moreBusy || busy}
          style={styles.secondary} onPress={() => void older()}><Text style={styles.secondaryText}>{moreBusy ? 'جارٍ التحميل…' : 'تحميل الرسائل الأقدم'}</Text></Pressable>}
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
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: {
    width: '100%', maxWidth: 960, alignSelf: 'center',
    paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40,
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
