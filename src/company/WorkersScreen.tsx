import { useEffect, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, Share,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { ErpMaskHeader } from '../components/ErpMask';
import { isCompanyAdmin, useCompanySession, type CompanySession } from '../session/CompanySession';
import {
  NO_PERMISSIONS, PERMISSION_LABELS, ROLE_LABELS,
  type Permissions,
} from './permissions';
import {
  companyRepository, CompanyValidationError, inviteLink,
  type Invitation, type Member,
} from './repository';

function PermissionChecks({
  value, onChange,
}: {
  value: Permissions;
  onChange: (next: Permissions) => void;
}) {
  return (
    <View>
      {PERMISSION_LABELS.map(({ key, label, caption }) => {
        const checked = value[key];
        return (
          <Pressable
            key={key}
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={label}
            onPress={() => onChange({ ...value, [key]: !checked })}
            style={styles.checkRow}
          >
            <View style={[styles.checkBox, checked && styles.checkBoxOn]}>
              <Text style={styles.checkMark}>{checked ? '✓' : ''}</Text>
            </View>
            <View style={styles.checkText}>
              <Text style={styles.checkLabel}>{label}</Text>
              <Text style={styles.checkCaption}>{caption}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function permissionSummary(permissions: Permissions): string {
  const names = PERMISSION_LABELS.filter(({ key }) => permissions[key]).map(({ label }) => label);
  return names.length ? names.join('، ') : 'بدون صلاحيات';
}

export function WorkersScreen() {
  const session = useCompanySession();
  const admin = isCompanyAdmin(session);
  // Clear sensitive worker and invitation data when the session scope changes.
  return <CompanyWorkersForm key={JSON.stringify([session.companyId, session.user.uid, admin])}
    session={session} admin={admin} />;
}

function CompanyWorkersForm({ session, admin }: { session: CompanySession; admin: boolean }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loadResult, setLoadResult] = useState<{ attempt: number; state: 'ready' | 'error' } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const state = loadResult?.attempt === attempt ? loadResult.state : 'loading';
  const [name, setName] = useState('');
  const [workerWhatsApp, setWorkerWhatsApp] = useState('');
  const [permissions, setPermissions] = useState<Permissions>({
    ...NO_PERMISSIONS, sales: true, products: true, customers: true,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [lastLink, setLastLink] = useState('');
  const [lastWorkerId, setLastWorkerId] = useState('');
  const [makeAdmin, setMakeAdmin] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingPermissions, setEditingPermissions] = useState<Permissions>(NO_PERMISSIONS);

  useEffect(() => {
    if (!admin) return;
    let active = true;
    Promise.all([
      companyRepository().listMembers(session.companyId),
      companyRepository().listInvitations(session.companyId),
    ]).then(([memberRows, invitationRows]) => {
      if (!active) return;
      setMembers(memberRows);
      setInvitations(invitationRows);
      setLoadResult({ attempt, state: 'ready' });
    }).catch(() => { if (active) setLoadResult({ attempt, state: 'error' }); });
    return () => { active = false; };
  }, [admin, session.companyId, attempt]);

  const run = async (action: () => Promise<void>, ok: string) => {
    if (busy) return;
    setBusy(true); setMessage(null); setSuccess(null);
    try {
      await action();
      setSuccess(ok);
      setAttempt((value) => value + 1);
    } catch (error) {
      setMessage(error instanceof CompanyValidationError
        ? error.message
        : 'تعذر تنفيذ العملية. تأكد أن قواعد Firebase الجديدة منشورة وصلاحيتك مدير.');
    } finally { setBusy(false); }
  };

  const createInvite = () => run(async () => {
    const invite = await companyRepository().createInvitation(
      session.companyId, session.user.uid, name, permissions, makeAdmin, workerWhatsApp,
    );
    setLastLink(inviteLink(invite));
    setLastWorkerId(invite.workerId ?? '');
    setName('');
    setWorkerWhatsApp('');
  }, 'تم إنشاء الدعوة. انسخ الرابط أو شاركه مع العامل؛ الرابط صالح 7 أيام ويُستخدم مرة واحدة.');

  const shareLink = async (link: string) => {
    try {
      if (Platform.OS === 'web') {
        const clipboard = (globalThis as { navigator?: { clipboard?: { writeText: (t: string) => Promise<void> } } })
          .navigator?.clipboard;
        if (clipboard) {
          await clipboard.writeText(link);
          setSuccess('تم نسخ رابط الدعوة.');
          return;
        }
      }
      await Share.share({ message: `دعوة للانضمام إلى VIT ERP: ${link}` });
    } catch {
      setMessage('تعذرت المشاركة/النسخ. انسخ الرابط يدوياً من الخانة.');
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ErpMaskHeader
          title="👷 العمال والصلاحيات"
          actions={[
            { key: 'new', label: 'جديد (دعوة)', disabled: !admin, onPress: () => void createInvite() },
            { key: 'search', label: 'بحث (تحديث)', onPress: () => setAttempt((v) => v + 1) },
            { key: 'print', onPress: () => { if (Platform.OS === 'web') globalThis.print?.(); } },
          ]}
        />

        {!admin && (
          <View style={styles.card}>
            <Text style={styles.notice}>إدارة العمال والدعوات لصاحب المحل والمدير فقط.</Text>
          </View>
        )}

        {admin && state === 'loading' && <ActivityIndicator color="#246BFD" style={styles.loading} />}
        {admin && state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>
              تعذر تحميل العمال. قد تحتاج قواعد Firebase الجديدة إلى النشر أولاً.
            </Text>
            <Pressable accessibilityRole="button" style={styles.secondary}
              onPress={() => setAttempt((value) => value + 1)}>
              <Text style={styles.secondaryText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        {admin && state === 'ready' && (
          <>
            {message && <Text style={styles.error}>{message}</Text>}
            {success && <Text style={styles.success}>{success}</Text>}

            <View style={styles.card}>
              <Text style={styles.cardTitle}>دعوة عامل جديد</Text>
              <Text style={styles.hint}>
                النظام يولّد للعامل ID خاصاً. العامل يفتح الرابط أول مرة فقط ويضع كلمة مروره،
                ثم يدخل دائماً بـID العامل وكلمة مروره ويرى فقط ما سمحت له به.
                لا توجد كلمة مرور مشتركة.
              </Text>
              <Text style={styles.label}>اسم العامل *</Text>
              <TextInput
                accessibilityLabel="اسم العامل"
                value={name}
                onChangeText={setName}
                placeholder="مثال: أحمد"
                placeholderTextColor="#8A94A6"
                style={styles.input}
              />
              <Text style={styles.label}>رقم واتساب العامل لاستعادة كلمة المرور (اختياري)</Text>
              <TextInput
                accessibilityLabel="رقم واتساب العامل"
                value={workerWhatsApp}
                onChangeText={setWorkerWhatsApp}
                placeholder="07701234567"
                placeholderTextColor="#8A94A6"
                keyboardType="phone-pad"
                style={styles.input}
              />
              <Text style={styles.hint}>
                إذا نسي العامل كلمة مروره، يقدر يطلب كود تحقق على هذا الرقم عبر واتساب
                (بعد تفعيل خدمة الإرسال)، أو تطلب له دعوة جديدة من هنا.
              </Text>
              <Text style={styles.label}>صلاحيات العامل</Text>
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: makeAdmin }}
                accessibilityLabel="مدير admin بكل الصلاحيات"
                onPress={() => setMakeAdmin(!makeAdmin)} style={styles.checkRow}>
                <View style={[styles.checkBox, makeAdmin && styles.checkBoxOn]}>
                  <Text style={styles.checkMark}>{makeAdmin ? '✓' : ''}</Text>
                </View>
                <View style={styles.checkText}>
                  <Text style={styles.checkLabel}>👑 مدير (admin) — كل الصلاحيات</Text>
                  <Text style={styles.checkCaption}>يدير العمال والدعوات وكل الأقسام مثل صاحب المحل</Text>
                </View>
              </Pressable>
              {!makeAdmin && <PermissionChecks value={permissions} onChange={setPermissions} />}
              <Pressable accessibilityRole="button" disabled={busy}
                onPress={() => void createInvite()}
                style={[styles.primary, busy && styles.disabled]}>
                <Text style={styles.primaryText}>{busy ? 'جارٍ الإنشاء...' : 'إنشاء رابط دعوة'}</Text>
              </Pressable>
              {lastLink !== '' && (
                <>
                  {lastWorkerId !== '' && (
                    <Text style={styles.success}>ID العامل للدخول: {lastWorkerId}</Text>
                  )}
                  <Text style={styles.label}>رابط الدعوة (انسخه وأرسله للعامل بنفسك)</Text>
                  <TextInput
                    accessibilityLabel="رابط الدعوة"
                    value={lastLink}
                    editable={false}
                    selectTextOnFocus
                    style={[styles.input, styles.linkInput]}
                  />
                  <Pressable accessibilityRole="button" style={styles.secondary}
                    onPress={() => void shareLink(lastLink)}>
                    <Text style={styles.secondaryText}>
                      {Platform.OS === 'web' ? 'نسخ الرابط' : 'مشاركة الرابط'}
                    </Text>
                  </Pressable>
                </>
              )}
            </View>

            <Text style={styles.section}>العمال الحاليون ({members.length})</Text>
            {members.map((member) => (
              <View key={member.id} style={styles.card}>
                <Text style={styles.memberName}>
                  {member.displayName} — {ROLE_LABELS[member.role] ?? member.role}
                  {member.status === 'inactive' ? ' (موقوف)' : ''}
                </Text>
                {member.workerId ? <Text style={styles.meta}>ID العامل: {member.workerId}</Text> : null}
                {member.email && !member.email.endsWith('@workers.vit-erp.app')
                  ? <Text style={styles.meta}>{member.email}</Text> : null}
                <Text style={styles.meta}>الصلاحيات: {permissionSummary(member.permissions)}</Text>
                {member.role !== 'owner' && member.id !== session.user.uid && (
                  <>
                    {editingId === member.id ? (
                      <>
                        <PermissionChecks value={editingPermissions} onChange={setEditingPermissions} />
                        <Pressable accessibilityRole="button" disabled={busy} style={styles.primary}
                          onPress={() => void run(async () => {
                            await companyRepository().updateMemberPermissions(
                              session.companyId, member.id, editingPermissions,
                            );
                            setEditingId(null);
                          }, 'تم تحديث صلاحيات العامل.')}>
                          <Text style={styles.primaryText}>حفظ الصلاحيات</Text>
                        </Pressable>
                        <Pressable accessibilityRole="button" style={styles.secondary}
                          onPress={() => setEditingId(null)}>
                          <Text style={styles.secondaryText}>إلغاء</Text>
                        </Pressable>
                      </>
                    ) : (
                      <Pressable accessibilityRole="button" style={styles.secondary}
                        onPress={() => {
                          setEditingId(member.id);
                          setEditingPermissions(member.permissions);
                        }}>
                        <Text style={styles.secondaryText}>تعديل الصلاحيات</Text>
                      </Pressable>
                    )}
                    <Pressable accessibilityRole="button" disabled={busy}
                      style={member.status === 'active' ? styles.danger : styles.secondary}
                      onPress={() => void run(
                        () => companyRepository().setMemberStatus(
                          session.companyId, member.id,
                          member.status === 'active' ? 'inactive' : 'active',
                        ),
                        member.status === 'active'
                          ? 'تم إيقاف العامل؛ لن يستطيع الدخول إلى بيانات المحل.'
                          : 'تمت إعادة تفعيل العامل.',
                      )}>
                      <Text style={member.status === 'active' ? styles.dangerText : styles.secondaryText}>
                        {member.status === 'active' ? 'إيقاف العامل' : 'إعادة تفعيل العامل'}
                      </Text>
                    </Pressable>
                  </>
                )}
              </View>
            ))}

            <Text style={styles.section}>الدعوات</Text>
            {invitations.length === 0 && (
              <View style={styles.card}><Text style={styles.notice}>لا توجد دعوات بعد.</Text></View>
            )}
            {invitations.map((invitation) => (
              <View key={invitation.id} style={styles.card}>
                <Text style={styles.memberName}>{invitation.displayName}</Text>
                {invitation.workerId
                  ? <Text style={styles.meta}>ID العامل: {invitation.workerId}</Text> : null}
                <Text style={styles.meta}>{invitation.role === 'admin' ? '👑 مدير (admin) — ' : ''}الصلاحيات: {permissionSummary(invitation.permissions)}</Text>
                <Text style={styles.meta}>
                  الحالة: {invitation.status === 'pending' ? 'بانتظار القبول'
                    : invitation.status === 'accepted' ? 'تم قبولها'
                      : invitation.status === 'cancelled' ? 'ملغاة' : 'منتهية'}
                  {invitation.expiresAt
                    ? ` · تنتهي ${invitation.expiresAt.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' })}`
                    : ''}
                </Text>
                {invitation.status === 'pending' && (
                  <>
                    <Pressable accessibilityRole="button" style={styles.secondary}
                      onPress={() => void shareLink(inviteLink({
                        companyId: session.companyId, token: invitation.id,
                        workerId: invitation.workerId,
                      }))}>
                      <Text style={styles.secondaryText}>
                        {Platform.OS === 'web' ? 'نسخ رابط الدعوة' : 'مشاركة رابط الدعوة'}
                      </Text>
                    </Pressable>
                    <Pressable accessibilityRole="button" disabled={busy} style={styles.danger}
                      onPress={() => void run(
                        () => companyRepository().cancelInvitation(session.companyId, invitation.id),
                        'تم إلغاء الدعوة.',
                      )}>
                      <Text style={styles.dangerText}>إلغاء الدعوة</Text>
                    </Pressable>
                  </>
                )}
              </View>
            ))}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 24, paddingBottom: 40 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  title: { color: '#14213D', fontSize: 20, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  section: { color: '#14213D', fontSize: 16, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 22, marginBottom: 10 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: '#E8ECF3', borderWidth: 1, padding: 18, marginBottom: 12 },
  cardTitle: { color: '#14213D', fontSize: 16, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  hint: { color: '#718096', textAlign: 'right', writingDirection: 'rtl', lineHeight: 21, marginTop: 8 },
  label: { color: '#14213D', fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginTop: 16, marginBottom: 6 },
  input: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, paddingHorizontal: 12,
    paddingVertical: 11, color: '#14213D', textAlign: 'right', fontSize: 14, minHeight: 48,
  },
  linkInput: { textAlign: 'left', fontSize: 11 },
  checkRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12, paddingVertical: 9 },
  checkBox: {
    width: 28, height: 28, borderRadius: 8, borderWidth: 2, borderColor: '#B6C2D6',
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF',
  },
  checkBoxOn: { backgroundColor: '#246BFD', borderColor: '#246BFD' },
  checkMark: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  checkText: { flex: 1 },
  checkLabel: { color: '#14213D', fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  checkCaption: { color: '#718096', fontSize: 11, textAlign: 'right', writingDirection: 'rtl', marginTop: 2 },
  memberName: { color: '#14213D', fontSize: 14, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  meta: { color: '#4A5568', textAlign: 'right', writingDirection: 'rtl', marginTop: 6, lineHeight: 20 },
  notice: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  error: { color: '#B3261E', textAlign: 'right', writingDirection: 'rtl', marginBottom: 12, lineHeight: 21 },
  success: { color: '#12805C', fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginBottom: 12, lineHeight: 21 },
  primary: { backgroundColor: '#246BFD', borderRadius: 13, padding: 15, alignItems: 'center', marginTop: 16 },
  primaryText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  secondary: { backgroundColor: '#E8F0FF', borderRadius: 12, padding: 13, alignItems: 'center', marginTop: 10 },
  secondaryText: { color: '#246BFD', fontWeight: '800' },
  danger: { backgroundColor: '#FDECEA', borderRadius: 12, padding: 13, alignItems: 'center', marginTop: 10 },
  dangerText: { color: '#B3261E', fontWeight: '800' },
  disabled: { opacity: 0.55 },
  loading: { marginTop: 30 },
});
