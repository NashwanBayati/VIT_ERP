import { keyboardScrollProps } from '../components/KeyboardViewport';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, FlatList, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';
import { definitions, emptyForm, MasterValidationError, type FormValues, type MasterKind } from './definitions';
import { MASTER_DATA_WRITES_ENABLED, masterDataRepository, type MasterRecord } from './repository';
import { matchesSearch } from '../searchText';
import { ContactPickerButton } from '../contacts/ContactPickerButton';
import { isPhoneOnlyName, matchesPhoneQuery, normalizeDigits, fillContactForm } from '../contacts/contactModel';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { DetailFields, RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { masterCommands, upsertVisibleRecord } from '../components/recordWorkspaceModel';
import { printRecord } from '../components/recordPrint';

type LoadState = 'loading' | 'ready' | 'error';

function formatValue(name: string, value: string | number | undefined): string {
  if (value === undefined || value === '') return '—';
  if (name === 'creditLimit' || name === 'purchasePrice' || name === 'salePrice') {
    const number = Number(value);
    if (Number.isFinite(number)) return `${number.toLocaleString('en-US')} د.ع`;
  }
  return String(value);
}

export function MasterDataScreen({ kind }: { kind: MasterKind }) {
  const { companyId, user } = useCompanySession();
  return <CompanyMasterDataScreen key={JSON.stringify([companyId, user.uid, kind])} kind={kind} />;
}

function CompanyMasterDataScreen({ kind }: { kind: MasterKind }) {
  const { companyId, user } = useCompanySession();
  const definition = definitions[kind];
  const [records, setRecords] = useState<MasterRecord[]>([]);
  const [nextId, setNextId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [canEdit, setCanEdit] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');

  const [moreBusy, setMoreBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<FormValues | null>(null);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const [contactSearchBusy, setContactSearchBusy] = useState(false);
  const [duplicateCandidates, setDuplicateCandidates] = useState<MasterRecord[]>([]);
  const [duplicateKey, setDuplicateKey] = useState('');
  const searchToken = useRef(0);
  const contactKind = kind === 'customers' || kind === 'suppliers' ? kind : null;
  const draftKey = JSON.stringify([form?.name ?? '', form?.phoneNumber ?? '', editingId ?? '']);
  const { action, t } = useLocalSearchParams<{ action?: string; t?: string }>();
  const handledAction = useRef<string | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const listRef = useRef<FlatList<MasterRecord>>(null);
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    generation.current += 1;
    async function load() {
      try {
        const repository = masterDataRepository();
        const [page, allowed] = await Promise.all([
          repository.list(companyId, kind),
          repository.canEdit(companyId, user.uid, kind),
        ]);
        if (!active) return;
        setRecords(page.records);
        setNextId(page.nextId);
        setCanEdit(allowed);
        setLoadState('ready');
      } catch {
        if (!active) return;
        setLoadState('error');
      }
    }
    void load();
    return () => {
      active = false;
      mounted.current = false;
      generation.current += 1;
    };
  }, [companyId, kind, user.uid, attempt]);

  // Side-menu "create new" deep link: open the add form once per tap,
  // only when data is ready and the user may edit.
  useEffect(() => {
    if (action !== 'new' || loadState !== 'ready' || !canEdit || !MASTER_DATA_WRITES_ENABLED) return;
    const key = `${kind}-new-${t ?? ''}`;
    if (handledAction.current === key) return;
    if (form || saving) { handledAction.current = key; return; }
    // This is an external navigation event, processed after the current
    // focused render. Cancel if a newer route or form state arrives first.
    const timer = setTimeout(() => {
      handledAction.current = key;
      setEditingId(undefined); setForm(emptyForm(kind)); setMessage(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [action, t, loadState, canEdit, kind, form, saving]);

  const refresh = () => {
    generation.current += 1;
    setLoadState('loading');
    setMoreBusy(false);
    setMessage(null);
    setAttempt((value) => value + 1);
  };

  const loadMore = async () => {
    if (!nextId || moreBusy) return;
    const request = generation.current;
    setMoreBusy(true);
    setMessage(null);
    try {
      const page = await masterDataRepository().list(companyId, kind, nextId);
      if (!mounted.current || request !== generation.current) return;
      setRecords((current) => [...current, ...page.records.filter((item) => !current.some((old) => old.id === item.id))]);
      setNextId(page.nextId);
    } catch {
      if (mounted.current && request === generation.current) setMessage('تعذر تحميل المزيد. تحقق من الاتصال وحاول مجدداً.');
    } finally {
      if (mounted.current && request === generation.current) setMoreBusy(false);
    }
  };

  const save = async (allowDuplicate = false) => {
    if (!form || !canEdit || saving) return;
    if (!MASTER_DATA_WRITES_ENABLED) {
      setMessage('الحفظ غير مفعّل حتى مراجعة ونشر قواعد الحماية.');
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      const repository = masterDataRepository();
      if (contactKind && !editingId && (form.name?.trim() || form.phoneNumber?.trim())
        && !(allowDuplicate && duplicateKey === draftKey)) {
        const matches = await repository.findContactRecords(companyId, contactKind,
          { name: form.name, phone: form.phoneNumber, exact: true });
        if (!mounted.current) return;
        if (matches.length) {
          setDuplicateCandidates(matches); setDuplicateKey(draftKey);
          setMessage('وجدنا سجلات مطابقة للاسم أو الرقم. اختر الموجود أو أكد إنشاء سجل مستقل.');
          return;
        }
      }
      const savedId = await repository.save(companyId, kind, form, editingId, user.uid);
      const confirmed = await repository.getById(companyId, kind, savedId).catch(() => null);
      if (!mounted.current) return;
      setForm(null); setEditingId(undefined); setSearch(''); setDuplicateCandidates([]); setDuplicateKey('');
      if (confirmed) {
        setRecords(current => upsertVisibleRecord(current, confirmed));
        workspace.open(savedId);
        setMessage('تم الحفظ وعرض السجل المحدد.');
      } else {
        setRecords(current => current.filter(row => row.id !== savedId));
        workspace.clear();
        setMessage('تم الحفظ، لكن تعذر التحقق من السجل الجديد. أعد فتح القائمة ولا تكرر الإنشاء.');
        setLoadState('loading'); setAttempt(value => value + 1);
      }
    } catch (error) {
      if (mounted.current) {
        setMessage(error instanceof MasterValidationError
          ? error.message
          : 'تعذر حفظ البيانات. تحقق من القيم والاتصال والصلاحية.');
      }
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const searchAllContacts = async () => {
    const query = search.trim();
    if (!contactKind || !query || contactSearchBusy || loadState !== 'ready') return;
    const token = ++searchToken.current;
    const request = generation.current;
    setContactSearchBusy(true); setMessage(null);
    try {
      const matches = await masterDataRepository().findContactRecords(companyId, contactKind,
        isPhoneOnlyName(query) ? { phone: query } : { name: query });
      if (!mounted.current || request !== generation.current || token !== searchToken.current) return;
      setRecords(current => matches.reduce((rows, record) => upsertVisibleRecord(rows, record), current));
      setMessage(matches.length ? `تم العثور على ${matches.length} سجل مطابق في الشركة.` : 'لا توجد سجلات مطابقة في الشركة.');
    } catch { if (mounted.current && token === searchToken.current) setMessage('تعذر البحث في جميع السجلات. حاول مجدداً.'); }
    finally { if (mounted.current && token === searchToken.current) setContactSearchBusy(false); }
  };
  // Partial Arabic-aware search (see ../searchText): «تشيبس» finds all
  // chips and «تشيبس ليز» narrows to the matching one.
  const visibleRecords = records.filter((record) => (contactKind && isPhoneOnlyName(search) && matchesPhoneQuery(record.values.phoneNumber, search)) || matchesSearch(
    [record.id, ...Object.values(record.values)]
      .filter((value) => typeof value === 'string').join(' '), search));
  const scopedRecords = loadState === 'ready' ? visibleRecords : [];
  const workspace = useRecordWorkspace(scopedRecords, `${companyId}:${user.uid}:${kind}`);
  const currentRecord = workspace.selected;
  const tab = form ? 'details' : currentRecord ? workspace.tab : 'list';
  const canWrite = canEdit && MASTER_DATA_WRITES_ENABLED;
  const commands = masterCommands(currentRecord?.values.status, canWrite,
    loadState === 'ready', !!currentRecord?.incomplete, saving || !!form);
  const fieldsFor = (record: MasterRecord) => [
    { label: 'رقم السجل', value: record.id },
    ...definition.fields.map(field => ({ label: field.label, value: formatValue(field.name, record.values[field.name]) })),
    { label: 'الحالة', value: record.values.status === 'active' ? 'نشط' : 'غير نشط' },
    ...(kind === 'customers' ? [{ label: 'آخر تعديل بواسطة', value: record.editorName ?? 'غير مسجل' }] : []),
  ];
  const begin = (item?: MasterRecord, deactivate = false) => {
    if (item) workspace.open(item.id); else workspace.clear();
    setDuplicateCandidates([]); setDuplicateKey('');
    setEditingId(item?.id);
    setForm(item ? { ...item.values, ...(deactivate ? { status: 'inactive' as const } : {}) } : emptyForm(kind));
    setMessage(deactivate ? 'راجع الحالة «غير نشط» واضغط حفظ لتأكيد التعطيل. الحذف النهائي ممنوع لحماية الفواتير.' : null);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  };

  const header = (
    <>

      <Text style={styles.intro}>بيانات الشركة الحالية فقط</Text>
      {kind === 'warehouses' && (
        <Text style={styles.notice}>تُدار تعريفات المخازن هنا؛ راجع الأرصدة في قسم المخزون.</Text>
      )}
      {!MASTER_DATA_WRITES_ENABLED && (
        <Text style={styles.notice}>العرض متاح؛ الحفظ متوقف إلى أن تُراجع قواعد الحماية وتُنشر بموافقتك.</Text>
      )}
      {loadState === 'ready' && !canEdit && <Text style={styles.notice}>صلاحيتك تتيح عرض البيانات فقط.</Text>}
      <RecordTabs busy={saving} tab={tab} count={scopedRecords.length} detailsEnabled={!!currentRecord || !!form}
        listEnabled={!form} onList={workspace.list} onDetails={() => workspace.open()} />
      {form && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{editingId ? 'تعديل' : 'إضافة'} {definition.singular}</Text>
          {contactKind && <ContactPickerButton currentName={form.name} currentPhone={form.phoneNumber}
            disabled={saving} onApply={values => {
              setForm(current => current && fillContactForm(current, values));
              setDuplicateCandidates([]); setDuplicateKey(''); setMessage(null);
            }} />}
          {definition.fields.map((field) => (
            <View key={field.name} style={styles.field}>
              <Text style={styles.label}>{field.label}{field.required ? ' *' : ''}</Text>
              <TextInput
                accessibilityLabel={field.label}
                value={form[field.name] ?? ''}
                editable={!saving}
                onChangeText={(text) => setForm((current) => current && { ...current, [field.name]: field.name === 'phoneNumber' ? normalizeDigits(text) : text })}
                keyboardType={field.numeric ? 'number-pad' : field.name === 'phoneNumber' ? 'phone-pad' : field.name === 'email' ? 'email-address' : 'default'}
                autoCapitalize={field.name === 'email' ? 'none' : 'sentences'}
                multiline={field.name === 'notes'}
                maxLength={field.maxLength}
                style={styles.input}
              />
            </View>
          ))}
          {kind === 'products' && (
            <Pressable accessibilityRole="button" style={styles.secondaryButton} disabled={saving}
              onPress={() => setForm({ ...form, itemType: form.itemType === 'service' ? 'product' : 'service' })}>
              <Text style={styles.secondaryText}>
                النوع: {form.itemType === 'service' ? 'خدمة (بدون مخزون) ✂' : 'منتج (يخصم مخزون)'} — اضغط للتغيير
              </Text>
            </Pressable>
          )}
          {kind === 'customers' && <Text style={styles.muted}>الموظف المسؤول: يُسجّل تلقائياً عند الحفظ.</Text>}
          <Pressable accessibilityRole="button" style={styles.secondaryButton} disabled={saving} onPress={() => setForm({ ...form, status: form.status === 'active' ? 'inactive' : 'active' })}>
            <Text style={styles.secondaryText}>الحالة: {form.status === 'active' ? 'نشط' : 'غير نشط'} (تغيير)</Text>
          </Pressable>
          {contactKind && duplicateCandidates.length > 0 && duplicateKey === draftKey && <View style={styles.card}>
            <Text style={styles.notice}>سجلات موجودة تحمل الاسم أو الهاتف نفسه. لا تُعدّل تلقائياً.</Text>
            {duplicateCandidates.map(record => <Pressable key={record.id} accessibilityRole="button"
              disabled={saving} style={styles.secondaryButton}
              onPress={() => confirmRecordAction('عرض السجل الموجود', 'سيتم ترك بيانات النموذج غير المحفوظة.', () => {
                setRecords(current => upsertVisibleRecord(current, record)); setSearch(''); setForm(null);
                setEditingId(undefined); setDuplicateCandidates([]); setDuplicateKey(''); setMessage(null); workspace.open(record.id);
              })}>
              <Text style={styles.secondaryText}>{record.values.name || 'اسم غير متاح'} • {record.values.phoneNumber || 'بدون هاتف'} • {record.values.status === 'active' ? 'نشط' : 'غير نشط'}</Text>
            </Pressable>)}
            <Pressable accessibilityRole="button" disabled={saving} style={styles.secondaryButton} onPress={() => void save(true)}>
              <Text style={styles.secondaryText}>حفظ سجل مستقل رغم التطابق</Text>
            </Pressable>
          </View>}
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !MASTER_DATA_WRITES_ENABLED || saving }}
            disabled={!MASTER_DATA_WRITES_ENABLED || saving} style={[styles.primaryButton, (!MASTER_DATA_WRITES_ENABLED || saving) && styles.disabled]} onPress={() => void save()}>
            <Text style={styles.primaryButtonText}>{saving ? 'جارٍ الحفظ...' : 'حفظ'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.secondaryButton} disabled={saving} onPress={() => { setForm(null); setMessage(null); if (!currentRecord) workspace.list(); }}>
            <Text style={styles.secondaryText}>إلغاء</Text>
          </Pressable>
        </View>
      )}
      {message && <Text accessibilityRole="alert" style={(message.startsWith('تم الحفظ وعرض') || message.startsWith('تم العثور')) ? styles.success : styles.error}>{message}</Text>}
      {loadState === 'loading' && <ActivityIndicator style={styles.loading} color="#246BFD" />}
      {loadState === 'error' && (
        <View style={styles.card}>
          <Text style={styles.error}>تعذر تحميل البيانات. تحقق من الاتصال أو الصلاحيات.</Text>
          <Pressable accessibilityRole="button" onPress={refresh} style={styles.secondaryButton}><Text style={styles.secondaryText}>إعادة المحاولة</Text></Pressable>
        </View>
      )}
      {loadState === 'ready' && tab === 'list' && (
        <TextInput
          ref={searchRef}
          accessibilityLabel="بحث في السجلات"
          value={search}
          onChangeText={(text) => { searchToken.current += 1; setContactSearchBusy(false); setSearch(text); workspace.clear(); }}
          onSubmitEditing={() => void searchAllContacts()}
          placeholder={`ابحث في ${definition.title} بالاسم أو الهاتف أو الرمز أو ID`}
          placeholderTextColor="#718096"
          style={styles.searchInput}
        />
      )}
      {contactKind && loadState === 'ready' && tab === 'list' && !!search.trim() && (
        <Pressable accessibilityRole="button" disabled={contactSearchBusy} onPress={() => void searchAllContacts()} style={styles.secondaryButton}>
          <Text style={styles.secondaryText}>{contactSearchBusy ? 'جارٍ البحث...' : 'بحث في جميع سجلات الشركة'}</Text>
        </Pressable>
      )}
      {loadState === 'ready' && tab === 'list' && <>
        <RecordTable disabled={saving} selectedId={currentRecord?.id} onSelect={workspace.select}
          columns={[{ label: 'الاسم', flex: 1.5 }, { label: kind === 'warehouses' ? 'رمز المخزن' : 'الهاتف' }, { label: 'الحالة', flex: 0.8 }]}
          rows={scopedRecords.map(item => ({
            id: item.id, label: item.values.name || 'اسم غير متاح',
            cells: [{ value: item.values.name || 'اسم غير متاح', secondary: item.id },
              { value: formatValue(kind === 'warehouses' ? 'code' : 'phoneNumber', item.values[kind === 'warehouses' ? 'code' : 'phoneNumber']) },
              { value: item.values.status === 'active' ? 'نشط' : 'غير نشط', tone: item.values.status === 'active' ? 'good' : 'neutral' }],
          }))} />
        {currentRecord && <SelectedRecord title={currentRecord.values.name} subtitle={currentRecord.id}
          index={workspace.index} total={scopedRecords.length} onMove={workspace.move} busy={saving} />}
      </>}
    </>
  );

  useWorkspaceDraftGuard(!!form, saving, () => { setForm(null); setEditingId(undefined); setMessage(null); workspace.list(); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={currentRecord?.values.name}
        title={`${definition.icon} ${definition.title}`}
        actions={[
          { key: 'new', label: `إضافة ${definition.singular}`, disabled: !commands.create, onPress: () => begin() },
          { key: 'view', disabled: !currentRecord || !!form, onPress: () => { workspace.open(); listRef.current?.scrollToOffset({ offset: 0, animated: true }); } },
          ...(form ? [{ key: 'save' as const, disabled: !canWrite || saving, onPress: () => void save() }] : [
            { key: 'edit' as const, disabled: !commands.edit, onPress: () => { if (currentRecord) begin(currentRecord); } },
            { key: 'delete' as const, label: 'تعطيل', disabled: !commands.deactivate, onPress: () => { if (currentRecord) begin(currentRecord, true); } },
          ]),
          { key: 'print', disabled: !commands.print || !!form, onPress: () => { if (currentRecord) void printRecord(definition.singular, fieldsFor(currentRecord)); } },
        ]}
      />
      </View>
      <FlatList ref={listRef} contentContainerStyle={styles.content}
        data={tab === 'details' && currentRecord && !form ? [currentRecord] : []}
        keyExtractor={item => item.id} {...keyboardScrollProps} ListHeaderComponent={header}
        renderItem={({ item }) => <>
          <SelectedRecord title={item.values.name} subtitle={item.id} index={workspace.index}
            total={scopedRecords.length} onMove={workspace.move} busy={saving} />
          {item.incomplete && <Text style={styles.error}>بيانات هذا السجل غير مكتملة؛ يلزم التحقق منها قبل التعديل.</Text>}
          <DetailFields fields={fieldsFor(item)} />
        </>}
        ListFooterComponent={tab === 'list' && loadState === 'ready' && nextId ? (
          <Pressable accessibilityRole="button" disabled={moreBusy} onPress={() => void loadMore()} style={styles.secondaryButton}>
            <Text style={styles.secondaryText}>{moreBusy ? 'جارٍ التحميل...' : 'عرض المزيد'}</Text>
          </Pressable>
        ) : undefined}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 8, paddingBottom: 36 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  pageTitle: { color: '#14213D', fontSize: 20, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  intro: { color: '#718096', textAlign: 'right', marginTop: 8 },
  notice: { color: '#6E5B2C', backgroundColor: '#FFF6E5', borderRadius: 12, padding: 12, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl', marginTop: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderColor: '#E8ECF3', borderWidth: 1, padding: 16, marginTop: 14 },
  cardTitle: { fontWeight: '700', color: '#14213D', fontSize: 15, textAlign: 'right', writingDirection: 'rtl' },
  muted: { color: '#718096', textAlign: 'right', marginTop: 6 },
  detail: { color: '#4A5568', textAlign: 'right', writingDirection: 'rtl', marginTop: 6 },
  field: { marginTop: 13 },
  label: { color: '#14213D', textAlign: 'right', writingDirection: 'rtl', marginBottom: 6 },
  input: { borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, color: '#14213D', textAlign: 'right', minHeight: 44 },
  primaryButton: { backgroundColor: '#246BFD', borderRadius: 12, padding: 13, alignItems: 'center', marginTop: 14 },
  primaryButtonText: { color: '#FFFFFF', fontWeight: '700' },
  secondaryButton: { backgroundColor: '#E8F0FF', borderRadius: 12, padding: 12, alignItems: 'center', marginTop: 12 },
  secondaryText: { color: '#246BFD', fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: 0.5 },
  success: { color: '#137047', textAlign: 'right', lineHeight: 20, marginTop: 10, fontWeight: '700' },
  error: { color: '#AF3131', textAlign: 'right', writingDirection: 'rtl', lineHeight: 20, marginTop: 10 },
  loading: { marginTop: 24 },

  navRow: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between',
    gap: 10, marginBottom: 14,
  },
  nextButton: {
    backgroundColor: '#246BFD', borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 13,
  },
  nextButtonText: { color: '#FFFFFF', fontWeight: '900', fontSize: 14 },
  prevButton: {
    backgroundColor: '#E8F0FF', borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 13,
  },
  counter: { color: '#43516A', fontWeight: '800', fontSize: 13 },
  searchInput: {
    borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 12, padding: 13,
    color: '#14213D', textAlign: 'right', fontSize: 14,
    backgroundColor: '#FFFFFF', marginTop: 14,
  },

  bigCard: { backgroundColor: '#FFFFFF', borderRadius: 22, padding: 16, marginTop: 14, borderWidth: 1, borderColor: '#E3EBF7', shadowColor: '#246BFD', shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
  idRow: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 },
  statusPill: { fontWeight: '800', fontSize: 13, overflow: 'hidden', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  statusActive: { color: '#0B7A43', backgroundColor: '#E4F7EC' },
  statusInactive: { color: '#B3261E', backgroundColor: '#FDECEA' },
  idPill: { color: '#43516A', backgroundColor: '#EEF4FF', fontWeight: '700', fontSize: 11, overflow: 'hidden', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  hero: { flexDirection: 'row-reverse', gap: 12 },
  heroIconBox: { flex: 1.1, minHeight: 150, backgroundColor: '#EEF5FF', borderRadius: 18, alignItems: 'center', justifyContent: 'center', padding: 10 },
  heroEmoji: { fontSize: 56 },
  primaryBox: { flex: 1, backgroundColor: '#246BFD', borderRadius: 18, padding: 14, justifyContent: 'center' },
  primaryLabel: { color: '#DCE9FF', fontWeight: '800', fontSize: 13, textAlign: 'right' },
  primaryValue: { color: '#FFFFFF', fontWeight: '900', fontSize: 21, textAlign: 'right', marginTop: 5 },
  bigName: { color: '#14213D', fontSize: 22, fontWeight: '900', textAlign: 'right', marginTop: 16 },
  bigSubtitle: { color: '#718096', fontSize: 14, fontWeight: '700', textAlign: 'right', marginTop: 4 },
  tileGrid: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  tile: { width: '48%', flexGrow: 1, backgroundColor: '#F8FAFF', borderWidth: 1, borderColor: '#E8EEF7', borderRadius: 16, padding: 14, alignItems: 'flex-end' },
  tileIcon: { fontSize: 22, marginBottom: 6 },
  tileLabel: { color: '#718096', fontSize: 12, fontWeight: '800', textAlign: 'right' },
  tileValue: { color: '#14213D', fontSize: 15, fontWeight: '900', textAlign: 'right', marginTop: 3 },
});
