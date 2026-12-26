import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Image, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { DetailFields } from '../components/RecordWorkspace';
import { printRecord } from '../components/recordPrint';
import * as ImagePicker from 'expo-image-picker';
import { uploadCompanyLogo } from './logoImage';
import { isCompanyAdmin, useCompanySession, type CompanySession } from '../session/CompanySession';
import { companyRepository, CompanyValidationError, normalizeWhatsApp, type CompanyProfile } from './repository';

const empty: CompanyProfile = { name: '', logoUrl: '', phone: '', email: '', address: '', recoveryWhatsApp: '' };

export function ProfileScreen() {
  const session = useCompanySession();
  const admin = isCompanyAdmin(session);
  // A new tenant/user/permission scope must not inherit another's private form.
  return <CompanyProfileForm key={JSON.stringify([session.companyId, session.user.uid, admin])}
    session={session} admin={admin} />;
}

function CompanyProfileForm({ session, admin }: { session: CompanySession; admin: boolean }) {
  const [profile, setProfile] = useState<CompanyProfile>(empty);
  const [savedProfile, setSavedProfile] = useState<CompanyProfile>(empty);
  const [logoAsset, setLogoAsset] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [editing, setEditing] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!admin) return;
    let active = true;
    companyRepository().profile(session.companyId)
      .then((loaded) => { if (active) { setProfile(loaded); setSavedProfile(loaded); setState('ready'); } })
      .catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [admin, session.companyId]);

  const pickLogo = async () => {
    if (busy || !admin || !editing) return;
    setMessage(null); setSuccess(null); setBusy(true);
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], quality: 1,
      });
      if (result.canceled || !result.assets[0]) return;
      setLogoAsset(result.assets[0]);
      setSuccess('تم اختيار الصورة محلياً. لن تُرفع إلا عند حفظ البيانات.');
    } catch (error) {
      setMessage(error instanceof Error && /[\u0600-\u06FF]/.test(error.message)
        ? error.message
        : 'تعذر رفع اللوجو. تأكد أن قواعد Storage منشورة وصلاحيتك مدير.');
    } finally { setBusy(false); }
  };

  const save = async () => {
    if (busy || !admin || !editing) return;
    setBusy(true); setMessage(null); setSuccess(null);
    try {
      if (!profile.name.trim()) throw new CompanyValidationError('أدخل اسم الشركة.');
      if (profile.recoveryWhatsApp.trim() && !normalizeWhatsApp(profile.recoveryWhatsApp)) throw new CompanyValidationError('رقم واتساب التحقق غير صحيح.');
      const next = logoAsset ? { ...profile, logoUrl: await uploadCompanyLogo(session.companyId, logoAsset) } : profile;
      setProfile(next); setLogoAsset(null);
      await companyRepository().saveProfile(session.companyId, next, session.user.uid);
      setSavedProfile(next); setEditing(false);
      setSuccess('تم حفظ بيانات الشركة في قاعدة البيانات.');
    } catch (error) {
      setMessage(error instanceof CompanyValidationError
        ? error.message
        : 'تعذر الحفظ. تأكد أن قواعد Firebase الجديدة منشورة وصلاحيتك مدير.');
    } finally { setBusy(false); }
  };

  const field = (
    label: string, key: keyof CompanyProfile, placeholder: string,
    keyboardType: 'default' | 'phone-pad' | 'email-address' | 'url' = 'default',
  ) => (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={profile[key]}
        editable={!busy}
        onChangeText={(value) => { if (key === 'logoUrl') setLogoAsset(null); setProfile((current) => ({ ...current, [key]: value })); }}
        placeholder={placeholder}
        placeholderTextColor="#8A94A6"
        keyboardType={keyboardType}
        autoCapitalize={key === 'email' || key === 'logoUrl' ? 'none' : 'sentences'}
        style={styles.input}
      />
    </View>
  );

  const fieldsFor = (value: CompanyProfile) => [
    { label: 'اسم الشركة', value: value.name },
    { label: 'الهاتف', value: value.phone || '—' },
    { label: 'البريد الإلكتروني', value: value.email || '—' },
    { label: 'العنوان', value: value.address || '—' },
  ];
  const cancel = () => { setProfile(savedProfile); setLogoAsset(null); setEditing(false); setMessage(null); setSuccess(null); };
  useWorkspaceDraftGuard(editing, busy, cancel);
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={admin && state === 'ready' ? savedProfile.name : undefined}
          title="ملف الشركة"
          actions={editing ? [
            { key: 'save', disabled: busy, onPress: () => void save() },
            { key: 'cancel', disabled: busy, onPress: cancel },
          ] : [
            { key: 'edit', disabled: !admin || state !== 'ready' || busy, onPress: () => setEditing(true) },
            { key: 'print', disabled: !admin || state !== 'ready' || busy, onPress: () => void printRecord('ملف الشركة', fieldsFor(savedProfile)) },
          ]}
        />
      </View>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">


        {!admin && (
          <View style={styles.card}>
            <Text style={styles.notice}>
              بيانات الشركة الخاصة (الهاتف والإيميل والعنوان) يراها صاحب المحل والمدير فقط.
            </Text>
          </View>
        )}

        {admin && state === 'loading' && <ActivityIndicator color="#246BFD" style={styles.loading} />}
        {admin && state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>تعذر تحميل بيانات الشركة. تحقق من الاتصال والصلاحيات.</Text>
          </View>
        )}

        {admin && state === 'ready' && !editing && <>
          <DetailFields title="بيانات الشركة" fields={fieldsFor(savedProfile)} />
          {success && <Text style={styles.success}>{success}</Text>}
          <Text style={styles.hint}>اضغط تعديل لإدارة اللوغو وبيانات استعادة الحساب الخاصة.</Text>
        </>}
        {admin && state === 'ready' && editing && (
          <View style={styles.card}>
            {(logoAsset || profile.logoUrl.trim().startsWith('https://')) && (
              <Image
                source={{ uri: logoAsset?.uri ?? profile.logoUrl.trim() }}
                style={styles.logo}
                accessibilityLabel="شعار الشركة"
              />
            )}
            {field('اسم الشركة / المحل *', 'name', 'مثال: حلاقة النور')}
            {field('رقم الهاتف', 'phone', '0770...', 'phone-pad')}
            {field('رقم واتساب التحقق لاستعادة كلمة المرور', 'recoveryWhatsApp', '07701234567', 'phone-pad')}
            <Text style={styles.hint}>
              هذا الرقم المسجل يُستخدم للتحقق منك إذا نسيت كلمة المرور: تكتب الرقم بشاشة
              الدخول ويصلك كود تحقق عبر واتساب (بعد تفعيل خدمة الإرسال). احفظه برقمك
              الشخصي الصحيح.
            </Text>
            {field('البريد الإلكتروني', 'email', 'shop@example.com', 'email-address')}
            {field('موقع الشركة / العنوان', 'address', 'المدينة، الحي، الشارع')}
            <View style={styles.field}>
              <Text style={styles.label}>لوجو الشركة</Text>
              <Pressable accessibilityRole="button" disabled={busy}
                onPress={() => void pickLogo()}
                style={[styles.secondary, busy && styles.disabled]}>
                <Text style={styles.secondaryText}>
                  {busy ? 'جارٍ العمل...' : 'اختيار شعار من الجهاز'}
                </Text>
              </Pressable>
              {(logoAsset || profile.logoUrl.trim() !== '') && (
                <Pressable accessibilityRole="button" disabled={busy}
                  onPress={() => { setLogoAsset(null); setProfile((current) => ({ ...current, logoUrl: '' })); }}
                  style={styles.secondary}>
                  <Text style={styles.secondaryText}>إزالة اللوجو</Text>
                </Pressable>
              )}
            </View>
            {field('أو رابط اللوغو (https)', 'logoUrl', 'https://.../logo.png', 'url')}
            <Text style={styles.hint}>
              اسم الشركة واللوغو يظهران في ترويسة الفاتورة عند الطباعة والإرسال واتساب.
              الهاتف والإيميل والعنوان بيانات خاصة بالمدير.
            </Text>
            {message && <Text style={styles.error}>{message}</Text>}
            {success && <Text style={styles.success}>{success}</Text>}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  title: { color: '#14213D', fontSize: 20, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: '#E8ECF3', borderWidth: 1, padding: 18 },
  logo: { width: 96, height: 96, borderRadius: 16, alignSelf: 'center', marginBottom: 8, backgroundColor: '#EEF2F8' },
  field: { marginTop: 14 },
  label: { color: '#14213D', fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginBottom: 6 },
  input: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, paddingHorizontal: 12,
    paddingVertical: 11, color: '#14213D', textAlign: 'right', fontSize: 14, minHeight: 48,
  },
  hint: { color: '#718096', textAlign: 'right', writingDirection: 'rtl', lineHeight: 21, marginTop: 16 },
  notice: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  error: { color: '#B3261E', textAlign: 'right', writingDirection: 'rtl', marginTop: 12, lineHeight: 21 },
  success: { color: '#12805C', fontWeight: '700', textAlign: 'right', marginTop: 12 },
  secondary: {
    backgroundColor: '#EEF4FF', borderRadius: 12, padding: 13,
    alignItems: 'center', marginTop: 10,
  },
  secondaryText: { color: '#246BFD', fontWeight: '800' },
  primary: { backgroundColor: '#246BFD', borderRadius: 13, padding: 15, alignItems: 'center', marginTop: 18 },
  primaryText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  disabled: { opacity: 0.55 },
  loading: { marginTop: 30 },
});
