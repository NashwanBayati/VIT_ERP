import { useRef, useEffect, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, Share,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { DirectSearchPanel, useDirectSearch } from '../components/DirectSearchPanel';
import { PageContinuation } from '../components/PageContinuation';
import { mergeRows } from '../components/listPagination';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { printRecord } from '../components/recordPrint';
import { matchesSearch } from '../searchText';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { ContactPickerButton } from '../contacts/ContactPickerButton';
import { normalizeDigits, fillContactForm } from '../contacts/contactModel';
import { isCompanyAdmin, useCompanySession, type CompanySession } from '../session/CompanySession';
import {
  ALL_PERMISSIONS, NO_PERMISSIONS, PERMISSION_LABELS, ROLE_LABELS, roleForPermissions,
  type Permissions,
} from './permissions';
import {
  companyRepository, CompanyValidationError, inviteLink,
  type Invitation, type Member,
} from './repository';

function PermissionChecks({
  value, onChange, disabled = false,
}: {
  value: Permissions;
  onChange: (next: Permissions) => void;
  disabled?: boolean;
}) {
  return (
    <View>
      {PERMISSION_LABELS.map(({ key, label, caption }) => {
        const checked = value[key];
        return (
          <Pressable
            key={key}
            accessibilityRole="checkbox"
            accessibilityState={{ checked, disabled }} disabled={disabled}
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
  const [memberNext, setMemberNext] = useState<string | null>(null);
  const [inviteNext, setInviteNext] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const pageGeneration = useRef(0);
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
  const [inviteOpen, setInviteOpen] = useState(false);
  const [search, setSearch] = useState('');
  const direct = useDirectSearch(`${session.companyId}:${session.user.uid}:${attempt}`);
  const [editingPermissions, setEditingPermissions] = useState<Permissions>(NO_PERMISSIONS);

  useEffect(() => {
    if (!admin) return;
    let active = true;
    pageGeneration.current += 1;
    Promise.all([
      companyRepository().listMembers(session.companyId),
      companyRepository().listInvitations(session.companyId),
    ]).then(([memberRows, invitationRows]) => {
      if (!active) return;
      setMoreBusy(false);
      setMembers(memberRows.records); setMemberNext(memberRows.next);
      setInvitations(invitationRows.records); setInviteNext(invitationRows.next);
      setLoadResult({ attempt, state: 'ready' });
    }).catch(() => { if (active) { setMoreBusy(false); setLoadResult({ attempt, state: 'error' }); } });
    return () => { active = false; pageGeneration.current += 1; };
  }, [admin, session.companyId, attempt]);

  const loadMore = async () => {
    if (!admin || state !== 'ready' || busy || moreBusy || direct.busy || (!memberNext && !inviteNext)) return;
    const generation = pageGeneration.current;
    setMoreBusy(true); setMessage(null);
    try {
      const [m, i] = await Promise.all([
        memberNext ? companyRepository().listMembers(session.companyId, memberNext) : null,
        inviteNext ? companyRepository().listInvitations(session.companyId, inviteNext) : null,
      ]);
      if (generation !== pageGeneration.current) return;
      if (m) { setMembers(rows => mergeRows(rows, m.records, r => r.id)); setMemberNext(m.next); }
      if (i) { setInvitations(rows => mergeRows(rows, i.records, r => r.id)); setInviteNext(i.next); }
    } catch { if (generation === pageGeneration.current) setMessage('تعذر تحميل الصفحة التالية. حاول مجدداً.'); }
    finally { if (generation === pageGeneration.current) setMoreBusy(false); }
  };
  const scopedRows = admin && state === 'ready' ? [
    ...members.map(member => ({ id: 'member:' + member.id, kind: 'member' as const, record: member })),
    ...invitations.map(invite => ({ id: 'invite:' + invite.id, kind: 'invite' as const, record: invite })),
  ].filter(row => matchesSearch(`${row.record.displayName} ${row.record.workerId ?? ''}`, search)) : [];
  const workspace = useRecordWorkspace(scopedRows, `${session.companyId}:${session.user.uid}:workers`);
  const selection = workspace.selected;
  const tab = inviteOpen || editingId ? 'details' : selection ? workspace.tab : 'list';
  const selectedMember = selection?.kind === 'member' ? selection.record : undefined;
  const selectedInvite = selection?.kind === 'invite' ? selection.record : undefined;
  const canEditMember = !!selectedMember && selectedMember.role !== 'owner' && selectedMember.id !== session.user.uid;
  const canChange = admin && state === 'ready' && !busy && !moreBusy && !direct.busy && !inviteOpen && !editingId;
  const invitationStatus = (invite: Invitation) => invite.status === 'pending' ? 'بانتظار القبول'
    : invite.status === 'accepted' ? 'تم قبولها' : invite.status === 'cancelled' ? 'ملغاة' : 'منتهية';
  const printSelection = () => {
    if (!selection || !admin) return;
    const record = selection.record;
    void printRecord(selection.kind === 'member' ? 'بيانات العامل' : 'بيانات الدعوة', [
      { label: 'الاسم', value: record.displayName }, { label: 'رمز العامل', value: record.workerId || '—' },
      { label: 'الدور', value: ROLE_LABELS[record.role] ?? record.role },
      { label: 'الحالة', value: selection.kind === 'member' ? (record.status === 'active' ? 'نشط' : 'موقوف') : invitationStatus(selection.record) },
      { label: 'الصلاحيات', value: permissionSummary(record.permissions) },
    ]);
  };
  const run = async (action: () => Promise<void>, ok: string) => {
    if (busy || moreBusy || direct.busy || !admin || state !== 'ready') return;
    setBusy(true); setMessage(null); setSuccess(null);
    try {
      await action();
      setSuccess(ok);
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
    setInvitations(rows => mergeRows(rows, [{ id: invite.token, displayName: name.trim(), workerId: invite.workerId,
      role: makeAdmin ? 'admin' : roleForPermissions(permissions), permissions: makeAdmin ? { ...ALL_PERMISSIONS } : permissions,
      status: 'pending', createdAt: new Date(), expiresAt: new Date(Date.now() + 7 * 86400000) }], row => row.id));
    setLastLink(inviteLink(invite));
    setLastWorkerId(invite.workerId ?? '');
    setName('');
    setWorkerWhatsApp('');
  }, 'تم إنشاء الدعوة. انسخ الرابط أو شاركه مع العامل؛ الرابط صالح 7 أيام ويُستخدم مرة واحدة.');

  const changeMember = (member: Member) => {
    if (!admin || member.role === 'owner' || member.id === session.user.uid || busy) return;
    const deactivate = member.status === 'active';
    confirmRecordAction(deactivate ? 'إيقاف العامل' : 'إعادة تفعيل العامل',
      `${member.displayName} — ${deactivate ? 'سيُمنع من الوصول إلى بيانات الشركة.' : 'سيستعيد الصلاحيات المحددة له.'}`,
      () => void run(async () => {
        const status = deactivate ? 'inactive' : 'active';
        await companyRepository().setMemberStatus(session.companyId, member.id, status);
        setMembers(rows => rows.map(row => row.id === member.id ? { ...row, status } : row));
      },
        deactivate ? 'تم إيقاف العامل.' : 'تمت إعادة تفعيل العامل.'));
  };
  const cancelInvitation = (invitation: Invitation) => {
    if (!admin || busy || invitation.status !== 'pending') return;
    confirmRecordAction('إلغاء الدعوة', `هل تريد إلغاء الدعوة الخاصة بـ ${invitation.displayName}؟ لن يعمل رابطها بعد ذلك.`,
      () => void run(async () => {
        await companyRepository().cancelInvitation(session.companyId, invitation.id);
        setInvitations(rows => rows.map(row => row.id === invitation.id ? { ...row, status: 'cancelled' } : row));
      }, 'تم إلغاء الدعوة.'));
  };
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

  useWorkspaceDraftGuard(inviteOpen || !!editingId, busy, () => { setInviteOpen(false); setEditingId(null); setName(''); setWorkerWhatsApp(''); setLastLink(''); workspace.list(); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={selection?.record.displayName}
          title={inviteOpen ? 'دعوة عامل' : editingId ? 'تعديل الصلاحيات' : 'العمال والصلاحيات'}
          actions={inviteOpen || editingId ? [] : [
            { key: 'new', label: 'دعوة جديدة', disabled: !canChange, onPress: () => { setInviteOpen(true); workspace.clear(); setLastLink(''); setLastWorkerId(''); } },
            { key: 'view', disabled: !selection || inviteOpen || !!editingId, onPress: () => workspace.open() },
            { key: 'edit', label: 'الصلاحيات', disabled: !canChange || !canEditMember,
              onPress: () => { if (!selectedMember) return; workspace.open(); setEditingId(selectedMember.id); setEditingPermissions(selectedMember.permissions); } },
            { key: 'delete', label: selectedInvite ? 'إلغاء الدعوة' : selectedMember?.status === 'inactive' ? 'تفعيل' : 'إيقاف',
              disabled: !canChange || (!canEditMember && selectedInvite?.status !== 'pending'),
              onPress: () => { if (selectedMember && canEditMember) changeMember(selectedMember); else if (selectedInvite) cancelInvitation(selectedInvite); } },
            { key: 'print', disabled: !selection || inviteOpen || !!editingId, onPress: printSelection },
          ]}
        />
      </View>
      <ScrollView key={`${tab}:${inviteOpen ? 'invite' : editingId ? 'permissions' : 'record'}`} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">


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

            <RecordTabs busy={busy} tab={tab} count={scopedRows.length} detailsEnabled={!!selection || inviteOpen}
              listEnabled={!inviteOpen && !editingId} onList={workspace.list} onDetails={() => workspace.open()} />
            {tab === 'list' && <>
              <TextInput value={search} onChangeText={value => { direct.reset(); setSearch(value); workspace.clear(); }}
                placeholder="بحث في العمال والدعوات المحمّلة" accessibilityLabel="بحث في العمال والدعوات" style={styles.input} />
              <DirectSearchPanel fields="بداية الاسم أو رمز العامل المطابق" query={search} busy={direct.busy}
                disabled={busy || moreBusy} feedback={direct.feedback} onSearch={() => void direct.run(
                  () => companyRepository().searchWorkerRecords(session.companyId, search), rows => {
                    const memberHits = rows.flatMap(row => row.kind === 'member' ? [row.record] : []);
                    const inviteHits = rows.flatMap(row => row.kind === 'invite' ? [row.record] : []);
                    setMembers(current => mergeRows(current, memberHits, row => row.id));
                    setInvitations(current => mergeRows(current, inviteHits, row => row.id));
                  })} />
              <RecordTable disabled={busy || direct.busy} selectedId={selection?.id} onSelect={workspace.select}
                columns={[{ label: 'الاسم', flex: 1.5 }, { label: 'النوع' }, { label: 'الحالة' }]}
                rows={scopedRows.map(row => ({ id: row.id, label: row.record.displayName,
                  cells: [{ value: row.record.displayName, secondary: row.record.workerId },
                    { value: row.kind === 'member' ? ROLE_LABELS[row.record.role] ?? row.record.role : 'دعوة' },
                    { value: row.kind === 'member' ? row.record.status === 'active' ? 'نشط' : 'موقوف' : invitationStatus(row.record),
                      tone: row.record.status === 'active' || row.record.status === 'accepted' ? 'good' : row.record.status === 'pending' ? 'warning' : 'neutral' }] }))} />
              <PageContinuation shown={scopedRows.length} loaded={members.length + invitations.length} searching={!!search.trim()}
                busy={busy || moreBusy || direct.busy} hasMore={!!memberNext || !!inviteNext} onMore={() => void loadMore()} />
            </>}
            {tab === 'details' && selection && !inviteOpen && <SelectedRecord title={selection.record.displayName}
              subtitle={selection.record.workerId} index={workspace.index} total={scopedRows.length}
              onMove={workspace.move} busy={busy || !!editingId} />}
            {inviteOpen &&             <View style={styles.card}>
              <Text style={styles.cardTitle}>دعوة عامل جديد</Text>
              <Text style={styles.hint}>
                النظام يولّد للعامل ID خاصاً. العامل يفتح الرابط أول مرة فقط ويضع كلمة مروره،
                ثم يدخل دائماً بـID العامل وكلمة مروره ويرى فقط ما سمحت له به.
                لا توجد كلمة مرور مشتركة.
              </Text>
              <ContactPickerButton currentName={name} currentPhone={workerWhatsApp} disabled={busy}
                phoneNote="رقم الاستعادة يقبل رقماً عراقياً فقط حسب إعدادات VIT. تستطيع استخدام الاسم وحده أو تعديل الرقم قبل إنشاء الدعوة."
                onApply={values => {
                  const filled = fillContactForm({ name, phoneNumber: workerWhatsApp }, values);
                  setName(filled.name); setWorkerWhatsApp(filled.phoneNumber);
                  setMessage(null);
                }} />
              <Text style={styles.label}>اسم العامل *</Text>
              <TextInput
                accessibilityLabel="اسم العامل"
                value={name}
                editable={!busy}
                onChangeText={setName}
                placeholder="مثال: أحمد"
                placeholderTextColor="#8A94A6"
                style={styles.input}
              />
              <Text style={styles.label}>رقم واتساب العامل لاستعادة كلمة المرور (اختياري)</Text>
              <TextInput
                accessibilityLabel="رقم واتساب العامل"
                value={workerWhatsApp}
                editable={!busy}
                onChangeText={value => setWorkerWhatsApp(normalizeDigits(value))}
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
              <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: makeAdmin, disabled: busy }} disabled={busy}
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
              {!makeAdmin && <PermissionChecks disabled={busy} value={permissions} onChange={setPermissions} />}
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
                          <Pressable accessibilityRole="button" disabled={busy} style={styles.secondary}
                onPress={() => { setInviteOpen(false); workspace.list(); }}>
                <Text style={styles.secondaryText}>العودة إلى القائمة</Text>
              </Pressable>
            </View>}

            {(tab === 'details' && selectedMember && !inviteOpen ? [selectedMember] : []).map((member) => (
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
                        <PermissionChecks disabled={busy} value={editingPermissions} onChange={setEditingPermissions} />
                        <Pressable accessibilityRole="button" disabled={busy} style={styles.primary}
                          onPress={() => void run(async () => {
                            await companyRepository().updateMemberPermissions(
                              session.companyId, member.id, editingPermissions,
                            );
                            setMembers(rows => rows.map(row => row.id === member.id ? { ...row, permissions: editingPermissions, role: roleForPermissions(editingPermissions) } : row));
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
                      onPress={() => changeMember(member)}>
                      <Text style={member.status === 'active' ? styles.dangerText : styles.secondaryText}>
                        {member.status === 'active' ? 'إيقاف العامل' : 'إعادة تفعيل العامل'}
                      </Text>
                    </Pressable>
                  </>
                )}
              </View>
            ))}

            {(tab === 'details' && selectedInvite && !inviteOpen ? [selectedInvite] : []).map((invitation) => (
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
                      onPress={() => cancelInvitation(invitation)}>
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
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 8, paddingBottom: 40 },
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
