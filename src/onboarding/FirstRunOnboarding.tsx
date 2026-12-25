import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, SafeAreaView, ScrollView, StyleSheet,
  Text, TextInput, View,
} from 'react-native';
import { masterDataRepository } from '../masterData/repository';
import {
  companyRepository, CompanyValidationError, type CompanyProfile,
} from '../company/repository';

type Status = 'pending' | 'completed' | 'skipped';

const STEPS = [
  {
    icon: '📱', title: 'أضف رقم هاتفك',
    text: 'هذا الرقم يساعدك لاحقاً في استرجاع الحساب والتواصل. اكتبه كما تستعمله في واتساب.',
    label: 'رقم الهاتف / واتساب', placeholder: 'مثال: 07701234567',
  },
  {
    icon: '🏪', title: 'تأكد من اسم الشركة',
    text: 'هذا الاسم سيظهر في التطبيق وعلى فواتيرك. عدّله الآن إذا أردت.',
    label: 'اسم الشركة / المحل', placeholder: 'مثال: حلاقة النور',
  },
  {
    icon: '📍', title: 'أضف عنوان المحل',
    text: 'المدينة والحي والشارع. العنوان خاص بك ولا يراه العمال.',
    label: 'العنوان', placeholder: 'مثال: بغداد، المنصور، شارع الأميرات',
  },
  {
    icon: '📦', title: 'أضف أول مخزون',
    text: 'عند المتابعة ننشئ المخزن الرئيسي تلقائياً إذا لم يكن لديك أي مخزن. أضف منتجاً وسعره، ثم أدخل الكمية الموجودة فعلاً. الفواتير تخصم الكمية تلقائياً.',
    label: '', placeholder: '',
  },
] as const;

export function FirstRunOnboarding({
  companyId, companyName, username, initialStep, onDone,
}: {
  companyId: string;
  companyName: string;
  username?: string;
  initialStep: number;
  onDone: (status: Status, href?: string) => void;
}) {
  const [step, setStep] = useState(Math.min(3, Math.max(0, initialStep)));
  const [profile, setProfile] = useState<CompanyProfile | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    companyRepository().profile(companyId)
      .then((loaded) => {
        if (active) setProfile({ ...loaded, name: loaded.name || companyName });
      })
      .catch(() => {
        if (active) {
          setProfile({ name: companyName, logoUrl: '', phone: '', email: '', address: '', recoveryWhatsApp: '' });
          setError('تعذر تحميل بيانات الشركة. يمكنك المتابعة وسيحاول الحفظ عند الضغط على التالي.');
        }
      });
    return () => { active = false; };
  }, [companyId, companyName]);

  const save = async (nextStep: number, status: Status, prepare?: () => Promise<void>): Promise<boolean> => {
    if (!profile || busy || saving.current) return false;
    if (!profile.name.trim()) {
      setError('أدخل اسم الشركة أولاً.');
      setStep(1);
      return false;
    }
    saving.current = true; setBusy(true); setError(null);
    try {
      if (prepare) await prepare();
      await companyRepository().saveOnboarding(
        companyId, { step: nextStep, status }, profile,
      );
      return true;
    } catch (saveError) {
      setError(saveError instanceof CompanyValidationError
        ? saveError.message
        : 'تعذر حفظ التقدم في Firebase. تأكد من الإنترنت وأن قواعد Firebase الجديدة منشورة، ثم حاول مجدداً.');
      return false;
    } finally { saving.current = false; setBusy(false); }
  };

  const next = async () => {
    if (step === 0 && profile && profile.phone.replace(/\D/g, '').length < 7) {
      setError('أدخل رقم هاتف صحيحاً، أو اضغط «تخطي هذه الخطوة».');
      return;
    }
    const nextStep = Math.min(3, step + 1);
    if (await save(nextStep, 'pending')) setStep(nextStep);
  };

  const skipStep = async () => {
    const nextStep = Math.min(3, step + 1);
    if (await save(nextStep, 'pending')) setStep(nextStep);
  };

  const finish = async (status: Status, href?: string) => {
    let destination = href;
    const prepare = status === 'completed' && step === 3 ? async () => {
      try {
        const warehouseId = await masterDataRepository().ensureDefaultWarehouse(companyId);
        // Existing inactive warehouses are not modified. Guide the user to
        // create a warehouse instead of opening a stock form with no choice.
        if (!warehouseId && href === '/sales?view=stock') {
          destination = '/master-data/warehouses?action=new';
        }
      } catch {
        throw new CompanyValidationError('تعذر إعداد المخزن. تحقق من الاتصال وحاول مجدداً، أو تخطَّ الإعداد وأضف مخزناً من القائمة لاحقاً.');
      }
    } : undefined;
    if (await save(3, status, prepare)) {
      // App will navigate after its authenticated navigator has mounted.
      onDone(status, destination ?? (status === 'completed' ? '/' : undefined));
    }
  };

  const current = STEPS[step];
  const value = !profile ? ''
    : step === 0 ? profile.phone : step === 1 ? profile.name : profile.address;
  const setValue = (nextValue: string) => {
    setProfile((loaded) => loaded && ({
      ...loaded,
      ...(step === 0 ? { phone: nextValue }
        : step === 1 ? { name: nextValue } : { address: nextValue }),
    }));
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          <Text style={styles.logo}>VIT</Text>
          <Text style={styles.welcome}>أهلاً بك في شركتك الجديدة 🎉</Text>
          {username ? (
            <View style={styles.idBox}>
              <Text style={styles.idLabel}>ID الدخول الخاص بك — احفظه</Text>
              <Text style={styles.idValue}>{username}</Text>
              <Text style={styles.idHint}>تدخل به مع كلمة مرورك في كل مرة.</Text>
            </View>
          ) : null}

          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${((step + 1) / STEPS.length) * 100}%` }]} />
          </View>
          <Text style={styles.stepCount}>الخطوة {step + 1} من {STEPS.length}</Text>

          <Text style={styles.icon}>{current.icon}</Text>
          <Text style={styles.title}>{current.title}</Text>
          <Text style={styles.text}>{current.text}</Text>

          {!profile ? <ActivityIndicator color="#246BFD" style={styles.loading} /> : (
            <>
              {step < 3 && (
                <View style={styles.field}>
                  <Text style={styles.label}>{current.label}</Text>
                  <TextInput
                    accessibilityLabel={current.label}
                    value={value}
                    onChangeText={setValue}
                    placeholder={current.placeholder}
                    placeholderTextColor="#8A94A6"
                    keyboardType={step === 0 ? 'phone-pad' : 'default'}
                    style={styles.input}
                    textAlign="right"
                  />
                </View>
              )}
              {error && <Text style={styles.error}>{error}</Text>}

              {step < 3 ? (
                <>
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => void next()}
                    style={[styles.primary, busy && styles.disabled]}>
                    <Text style={styles.primaryText}>{busy ? 'جارٍ الحفظ...' : 'حفظ والتالي ›'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={busy} onPress={() => void skipStep()}
                    style={styles.secondary}>
                    <Text style={styles.secondaryText}>تخطي هذه الخطوة</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable accessibilityRole="button" disabled={busy}
                    onPress={() => void finish('completed', '/master-data/products?action=new')}
                    style={[styles.primary, busy && styles.disabled]}>
                    <Text style={styles.primaryText}>{busy ? 'جارٍ إعداد المخزن...' : 'إضافة أول منتج'}</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={busy}
                    onPress={() => void finish('completed', '/sales?view=stock')}
                    style={styles.secondary}>
                    <Text style={styles.secondaryText}>إدخال كمية مخزون (بعد إضافة المنتج)</Text>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={busy}
                    onPress={() => void finish('completed')}
                    style={styles.secondary}>
                    <Text style={styles.secondaryText}>إنهاء والذهاب للرئيسية</Text>
                  </Pressable>
                </>
              )}

              <Pressable accessibilityRole="button" disabled={busy}
                onPress={() => void finish('skipped')} style={styles.skipAll}>
                <Text style={styles.skipAllText}>تخطي الإعداد كله الآن</Text>
              </Pressable>
              <Text style={styles.savedHint}>تقدمك ينحفظ في Firebase، وإذا سكرت التطبيق تكمل من نفس الخطوة.</Text>
            </>
          )}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  content: { width: '100%', maxWidth: 560, alignSelf: 'center', padding: 20, paddingBottom: 40 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 24, borderColor: '#E8ECF3', borderWidth: 1, padding: 24 },
  logo: { color: '#246BFD', fontSize: 29, fontWeight: '900', textAlign: 'center' },
  welcome: { color: '#14213D', fontSize: 19, fontWeight: '900', textAlign: 'center', marginTop: 10, writingDirection: 'rtl' },
  idBox: { backgroundColor: '#E8F0FF', borderRadius: 16, padding: 14, marginTop: 16, alignItems: 'center' },
  idLabel: { color: '#43516A', fontSize: 12, fontWeight: '700', writingDirection: 'rtl' },
  idValue: { color: '#14213D', fontSize: 21, fontWeight: '900', marginTop: 4 },
  idHint: { color: '#718096', fontSize: 11, marginTop: 3, writingDirection: 'rtl' },
  progressTrack: { height: 8, backgroundColor: '#E8ECF3', borderRadius: 8, marginTop: 20, overflow: 'hidden', flexDirection: 'row-reverse' },
  progressFill: { height: 8, backgroundColor: '#16A878', borderRadius: 8 },
  stepCount: { color: '#718096', fontSize: 12, textAlign: 'center', marginTop: 7, writingDirection: 'rtl' },
  icon: { fontSize: 42, textAlign: 'center', marginTop: 18 },
  title: { color: '#14213D', fontSize: 21, fontWeight: '900', textAlign: 'center', marginTop: 8, writingDirection: 'rtl' },
  text: { color: '#43516A', fontSize: 14, lineHeight: 25, textAlign: 'center', marginTop: 9, writingDirection: 'rtl' },
  loading: { marginTop: 28 },
  field: { marginTop: 20 },
  label: { color: '#14213D', fontWeight: '800', textAlign: 'right', writingDirection: 'rtl', marginBottom: 7 },
  input: { borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 13, paddingHorizontal: 14, paddingVertical: 13, color: '#14213D', fontSize: 15, minHeight: 52, backgroundColor: '#F6F8FC' },
  error: { color: '#B3261E', textAlign: 'right', writingDirection: 'rtl', lineHeight: 21, marginTop: 13 },
  primary: { backgroundColor: '#246BFD', borderRadius: 13, padding: 15, alignItems: 'center', marginTop: 18 },
  primaryText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  secondary: { backgroundColor: '#EEF4FF', borderRadius: 13, padding: 14, alignItems: 'center', marginTop: 10 },
  secondaryText: { color: '#246BFD', fontWeight: '800', fontSize: 13 },
  skipAll: { alignItems: 'center', padding: 13, marginTop: 6 },
  skipAllText: { color: '#718096', fontWeight: '700' },
  savedHint: { color: '#8A94A6', fontSize: 11, textAlign: 'center', writingDirection: 'rtl', lineHeight: 18 },
  disabled: { opacity: 0.55 },
});
