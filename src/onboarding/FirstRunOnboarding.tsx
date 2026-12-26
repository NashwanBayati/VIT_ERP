import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams, usePathname } from 'expo-router';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { CompanySessionContext, type CompanySession } from '../session/CompanySession';
import { companyRepository, CompanyValidationError, type CompanyProfile } from '../company/repository';
import type { MasterRecord } from '../masterData/repository';
import type { ProductRecord } from '../products/repository';
import type { StockBalance } from '../sales/repository';
import { requestWorkspaceNavigation } from '../components/useWorkspaceDraftGuard';
import { readSetupProgress, writeSetupProgress } from './progressStorage';
import {
  deriveGuide, emptyGuidePreferences, guideStorageKey, isResolved,
  readGuidePreferences, setupDestination, STEP_LABEL, toggleOptionalStep,
  type GuidePreferences, type GuideStep, type GuideStepId,
} from './setupModel';

type GuideDashboardData = {
  companyId: string; customers: MasterRecord[]; warehouses: MasterRecord[];
  suppliers: MasterRecord[]; suppliersLoaded: boolean; products: ProductRecord[];
  stock: StockBalance[];
};

function allowed(session: CompanySession): boolean {
  return (session.role === 'owner' || session.role === 'admin')
    && session.permissions.dashboard && session.permissions.products
    && session.permissions.inventory && session.permissions.customers && session.permissions.suppliers;
}

export function FirstRunOnboarding({ session, data, dataError, onRefresh }: {
  session: CompanySession; data: GuideDashboardData | null; dataError: boolean; onRefresh: () => void;
}) {
  if (!allowed(session)) return null;
  return <CompanySetup key={guideStorageKey(session.companyId, session.user.uid)} session={session}
    data={data?.companyId === session.companyId ? data : null} dataError={dataError} onRefresh={onRefresh} />;
}

function CompanySetup({ session, data, dataError, onRefresh }: {
  session: CompanySession; data: GuideDashboardData | null; dataError: boolean; onRefresh: () => void;
}) {
  const { setup } = useLocalSearchParams<{ setup?: string }>();
  const storageKey = guideStorageKey(session.companyId, session.user.uid);
  const defaultOpen = session.role === 'owner' && session.onboardingStatus === 'pending';
  const [preferences, setPreferences] = useState<GuidePreferences | null>(null);
  const [storageError, setStorageError] = useState(false);
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [worker, setWorker] = useState<boolean | null>(null);
  const [reading, setReading] = useState(false);
  const [readError, setReadError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<GuideStepId | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [remoteFinished, setRemoteFinished] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const finishLock = useRef(false);
  const writeQueue = useRef<Promise<void>>(Promise.resolve());
  const preferenceRef = useRef<GuidePreferences | null>(null);
  const returnToGuide = useRef(false);
  const readKey = useRef<string | null>(null);

  const updatePreference = useCallback((next: GuidePreferences) => {
    preferenceRef.current = next;
    setPreferences(next);
    writeQueue.current = writeQueue.current.catch(() => undefined).then(() => writeSetupProgress(storageKey, JSON.stringify(next)))
      .catch(() => { setStorageError(true); });
  }, [storageKey]);

  useEffect(() => {
    let active = true;
    const init = (next: GuidePreferences) => {
      if (!active) return;
      const chosen = returnToGuide.current ? { ...next, opened: true } : next;
      preferenceRef.current = chosen; setPreferences(chosen);
    };
    readSetupProgress(storageKey).then(raw => init(readGuidePreferences(raw, defaultOpen)))
      .catch(() => { if (active) { setStorageError(true); init(emptyGuidePreferences(defaultOpen)); } });
    return () => { active = false; };
  }, [storageKey, defaultOpen]);

  // A guided form returns here through its explicit setup button. Existing
  // completed companies may open the guide deliberately without a forced modal.
  useFocusEffect(useCallback(() => {
    setSelected(null);
    if (setup === '1') {
      returnToGuide.current = true;
      if (preferenceRef.current && !preferenceRef.current.opened) {
        updatePreference({ ...preferenceRef.current, opened: true });
      }
    }
    return () => { returnToGuide.current = false; };
  }, [setup, updatePreference]));

  const opened = preferences?.opened === true;
  useFocusEffect(useCallback(() => {
    if (!opened) return;
    const requestKey = JSON.stringify([storageKey, refresh]);
    readKey.current = requestKey;
    let active = true;
    const stillCurrent = () => active && readKey.current === requestKey;
    setProfile(null); setWorker(null); setReadError(false); setReading(true);
    const repo = companyRepository();
    const profilePromise = repo.profile(session.companyId, { requireLive: true })
      .then(value => { if (stillCurrent()) setProfile(value); })
      .catch(() => { if (stillCurrent()) setReadError(true); });
    const workerPromise = Promise.all([repo.listMembers(session.companyId, { requireLive: true }), repo.listInvitations(session.companyId, { requireLive: true })])
      .then(([members, invites]) => {
        if (stillCurrent()) setWorker(members.some(m => m.role !== 'owner' && m.status === 'active')
          || invites.some(i => i.status === 'pending'));
      })
      .catch(() => { if (stillCurrent()) setReadError(true); });
    void Promise.all([profilePromise, workerPromise]).then(() => { if (stillCurrent()) setReading(false); });
    return () => { active = false; };
  }, [opened, refresh, session.companyId, storageKey]));

  const closeGuide = (next: GuidePreferences) => {
    updatePreference({ ...next, opened: false });
    if (setup === '1') router.setParams({ setup: undefined } as never);
  };

  if (!preferences) {
    return defaultOpen ? <View style={styles.card}>
      <ActivityIndicator color="#246BFD" /><Text style={styles.caption}>جارٍ تحضير دليل إعداد الشركة...</Text>
    </View> : null;
  }

  if (!preferences.opened) return (
    <Pressable accessibilityRole="button" onPress={() => updatePreference({ ...preferences, opened: true })}
      style={styles.collapsed}>
      <Text style={styles.title}>🎯 دليل إعداد الشركة</Text>
      <Text style={styles.caption}>خطوة بخطوة، أمثلة واضحة ومتابعة بياناتك المحفوظة. اضغط للفتح.</Text>
      {storageError && <Text style={styles.caption}>تعذر حفظ تفضيلات الدليل على هذا الجهاز.</Text>}
    </Pressable>
  );

  const steps = deriveGuide({
    profile, products: data?.products ?? null, warehouses: data?.warehouses ?? null,
    stock: data?.stock ?? null, hasCustomer: data ? data.customers.length > 0 : null,
    hasSupplier: data?.suppliersLoaded ? data.suppliers.length > 0 : null, hasWorker: worker,
  }, preferences.skipped);
  const resolved = steps.filter(s => isResolved(s.state)).length;
  const saved = steps.filter(s => s.state === 'done').length;
  const skippedCount = steps.filter(s => s.state === 'skipped').length;
  const recommended = steps.find(s => !isResolved(s.state) && s.state !== 'waiting') ?? steps.find(s => !isResolved(s.state));
  const current = steps.find(s => s.id === selected) ?? recommended;
  const completed = resolved === steps.length;
  const finishGuide = async () => {
    if (!completed || finishLock.current) return;
    if (!defaultOpen || remoteFinished) {
      closeGuide({ ...preferences, finished: true });
      return;
    }
    finishLock.current = true; setFinishing(true); setFinishError(null);
    try {
      // Existing fields only; no profile, transaction, warehouse or sample
      // data writes. Explicit owner action after verified resolved steps.
      await companyRepository().finishOwnerSetup(session.companyId, session.user.uid);
      setRemoteFinished(true);
      closeGuide({ ...preferences, finished: true });
    } catch (error) {
      setFinishError(error instanceof CompanyValidationError ? error.message
        : 'لم يُحفظ إنهاء الإعداد على الخادم. أعد المحاولة بعد التحقق من الاتصال أو اختر لاحقاً للإخفاء على هذا الجهاز.');
    } finally { finishLock.current = false; setFinishing(false); }
  };
  const openStep = (step: GuideStep) => {
    if (step.state === 'waiting' || step.state === 'not-needed') return;
    requestWorkspaceNavigation(() => router.push(setupDestination(step.href, Date.now()) as never));
  };

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <Pressable accessibilityRole="button" accessibilityLabel="إخفاء دليل الإعداد"
          onPress={() => closeGuide(preferences)} disabled={finishing} style={styles.secondary}>
          <Text style={styles.secondaryText}>لاحقاً</Text>
        </Pressable>
        <Text style={styles.title}>🎯 تحدي تجهيز شركتك</Text>
      </View>
      <Text style={styles.caption}>نفّذ الخطوات من الشاشات الحقيقية؛ لن نسجل أي مثال أو فاتورة نيابة عنك.</Text>
      {defaultOpen && session.ownerUsername && <Text style={styles.hint}>ID الدخول الخاص بك: {session.ownerUsername} — احفظه.</Text>}
      <View style={styles.progressTrack}>
        <View style={[styles.progressFill, { width: `${resolved / steps.length * 100}%` }]} />
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.progressText}>أنجزت {resolved} من {steps.length} خطوات · محفوظ فعلاً: {saved} · تخطي: {skippedCount}</Text>
      {(reading || !data && !dataError) && <Text style={styles.caption}>جارٍ التحقق من البيانات المحفوظة...</Text>}
      {(readError || dataError) && <View style={styles.warning}>
        <Text style={styles.caption}>بعض البيانات غير متحققة الآن. لا نعدّها محفوظة؛ تحقق من الاتصال وأعد قراءة الدليل من الرئيسية.</Text>
        <Pressable accessibilityRole="button" onPress={() => { setRefresh(n => n + 1); onRefresh(); }} style={styles.secondary}>
          <Text style={styles.secondaryText}>إعادة التحقق من البيانات</Text>
        </Pressable>
      </View>}
      {storageError && <Text style={styles.caption}>تعذر حفظ تفضيلات التخطي محلياً؛ قد تحتاج إلى إعادة اختيارها عند فتح التطبيق.</Text>}
      {completed && <View style={styles.challenge}>
        <Text style={styles.title}>✨ كل الخطوات جاهزة!</Text>
        <Text style={styles.caption}>تقدر ترجع للدليل أو تضيف المزيد من البيانات لاحقاً في القوائم.</Text>
        {finishError && <Text accessibilityLiveRegion="polite" style={styles.error}>{finishError}</Text>}
        <Pressable accessibilityRole="button" disabled={finishing}
          style={[styles.primary, finishing && { opacity: 0.6 }]} onPress={() => void finishGuide()}>
          <Text style={styles.primaryText}>{finishing ? 'جارٍ حفظ إنهاء الإعداد...' : 'إنهاء الإعداد والعودة للرئيسية'}</Text>
        </Pressable>
      </View>}
      {current && <View style={styles.challenge}>
        <Text style={styles.eyebrow}>الخطوة {steps.indexOf(current) + 1} · {current.optional ? 'اختيارية' : 'أساسية'} · {STEP_LABEL[current.state]}</Text>
        <Text style={styles.stepTitle}>{current.title}</Text>
        <Text style={styles.body}>{current.text}</Text>
        <View style={styles.example}>
          <Text style={styles.exampleText}>مثال توضيحي (لا يُحفظ): {current.example}</Text>
        </View>
        {current.state !== 'waiting' && current.state !== 'not-needed' && <>
          <Pressable accessibilityRole="button" onPress={() => openStep(current)} style={styles.primary}>
            <Text style={styles.primaryText}>{current.action} ‹</Text>
          </Pressable>
          <Text style={styles.caption}>بعد إكمال البيانات وحفظها، ارجع إلى الرئيسية أو اضغط «متابعة الإعداد».</Text>
          {current.optional && current.state !== 'done' && <Pressable accessibilityRole="button" style={styles.secondary}
            onPress={() => {
              updatePreference(toggleOptionalStep(preferences, current));
              setSelected(null);
            }}>
            <Text style={styles.secondaryText}>{current.state === 'skipped' ? 'إلغاء التخطي'
              : current.id === 'stock' ? 'ما عندي بضاعة حالياً / تخطي' : 'تخطي هذه الخطوة'}</Text>
          </Pressable>}
        </>}
        {current.state === 'waiting' && <Text style={styles.caption}>أكمل إعداد المنتج أو المخزن أولاً.</Text>}
      </View>}
      <Text style={styles.listTitle}>جميع خطوات الدليل</Text>
      {steps.map((step, index) => (
        <Pressable key={step.id} accessibilityRole="button"
          accessibilityLabel={`${step.title}، ${STEP_LABEL[step.state]}`}
          onPress={() => setSelected(step.id)}
          style={[styles.row, current?.id === step.id && styles.selectedRow]}>
          <Text style={[styles.badge, step.state === 'done' && styles.greenBadge]}>{step.state === 'done' ? '✓' : index + 1}</Text>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>{step.title}</Text>
            <Text style={styles.caption}>{step.optional ? 'اختيارية · ' : ''}{STEP_LABEL[step.state]}</Text>
          </View>
          <Text style={styles.chevron}>‹</Text>
        </Pressable>
      ))}
      <Text style={styles.caption}>بياناتك الحقيقية تُراجع عند العودة، والتخطي محفوظ على هذا الجهاز فقط. يمكنك إخفاء الدليل في أي وقت.</Text>
    </View>
  );
}

/** Add to existing route headers; parameter is set only when opening a
 * step. Existing draft guard asks before leaving an unsaved form. */
export function SetupResumeLink() {
  const session = useContext(CompanySessionContext);
  const pathname = usePathname();
  const { setup } = useLocalSearchParams<{ setup?: string }>();
  if (pathname === '/' || setup !== '1' || !session || !allowed(session)) return null;
  return <Pressable accessibilityRole="button" onPress={() => requestWorkspaceNavigation(() => router.navigate('/?setup=1' as never))}
    style={styles.resume}>
    <Text style={styles.secondaryText}>↩ متابعة الإعداد</Text>
  </Pressable>;
}

const rtl = { textAlign: 'right' as const, writingDirection: 'rtl' as const };
const styles = StyleSheet.create({
  card: { backgroundColor: '#FFF', borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 16, padding: 14, gap: 10 },
  collapsed: { backgroundColor: '#EEF4FF', borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 14, padding: 14, gap: 5 },
  header: { flexDirection: 'row', flexWrap: 'wrap-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { ...rtl, color: '#14213D', fontWeight: '900', fontSize: 17 },
  caption: { ...rtl, color: '#52617A', fontSize: 12, lineHeight: 20 },
  hint: { ...rtl, color: '#14213D', fontSize: 13, backgroundColor: '#E8F0FF', padding: 10, borderRadius: 9 },
  progressTrack: { backgroundColor: '#E8ECF3', height: 8, borderRadius: 8, flexDirection: 'row-reverse', overflow: 'hidden' },
  progressFill: { backgroundColor: '#16A878', height: 8, borderRadius: 8 },
  progressText: { ...rtl, color: '#356C61', fontSize: 12, fontWeight: '800' },
  challenge: { backgroundColor: '#F6F8FC', borderRadius: 12, padding: 13, gap: 9, borderWidth: 1, borderColor: '#E8ECF3' },
  eyebrow: { ...rtl, color: '#246BFD', fontWeight: '800', fontSize: 12 },
  stepTitle: { ...rtl, fontWeight: '900', fontSize: 19, color: '#14213D' },
  body: { ...rtl, color: '#43516A', fontSize: 14, lineHeight: 23 },
  example: { borderRadius: 10, padding: 10, backgroundColor: '#E4F8F1' },
  exampleText: { ...rtl, color: '#215D4B', fontWeight: '700', fontSize: 13, lineHeight: 21 },
  primary: { backgroundColor: '#246BFD', minHeight: 46, justifyContent: 'center', alignItems: 'center', borderRadius: 10, padding: 12 },
  primaryText: { color: '#FFF', fontWeight: '900', fontSize: 14, textAlign: 'center' },
  secondary: { backgroundColor: '#EEF4FF', minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8 },
  secondaryText: { color: '#246BFD', fontWeight: '800', fontSize: 12, textAlign: 'center' },
  resume: { backgroundColor: '#E8F0FF', alignSelf: 'flex-start', borderRadius: 10, padding: 10, minHeight: 42, justifyContent: 'center' },
  error: { ...rtl, color: '#B3261E', fontSize: 13, lineHeight: 21 },
  warning: { backgroundColor: '#FFF1E3', borderRadius: 10, padding: 10, gap: 7 },
  listTitle: { ...rtl, fontWeight: '900', color: '#14213D', fontSize: 14 },
  row: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10, borderRadius: 10, borderWidth: 1, borderColor: '#E8ECF3', padding: 9, minHeight: 51 },
  selectedRow: { borderColor: '#246BFD', backgroundColor: '#F4F7FF' },
  badge: { backgroundColor: '#EEF4FF', color: '#246BFD', minWidth: 30, textAlign: 'center', fontWeight: '900', borderRadius: 9, paddingVertical: 6 },
  greenBadge: { backgroundColor: '#E4F8F1', color: '#168461' },
  rowBody: { flex: 1 },
  rowTitle: { ...rtl, color: '#14213D', fontWeight: '800', fontSize: 14 },
  chevron: { color: '#246BFD', fontWeight: '900', fontSize: 18 },
});
