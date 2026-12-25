import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';
import { definitions, emptyForm, MasterValidationError, type FormValues, type MasterKind } from './definitions';
import { MASTER_DATA_WRITES_ENABLED, masterDataRepository, type MasterRecord } from './repository';
import { matchesSearch } from '../searchText';
import { ErpMaskHeader, ErpRecordNav } from '../components/ErpMask';

type LoadState = 'loading' | 'ready' | 'error';

const fieldIcons: Record<string, string> = {
  phoneNumber: '📞', address: '📍', email: '✉️', businessName: '🏢',
  customerCategory: '🏷️', creditLimit: '💳', notes: '📝', code: '🔢',
  sku: '🔢', barcode: '🧾', unit: '📐', purchasePrice: '💰',
  salePrice: '🏷️', minimumStock: '⚠️', itemType: '🗂️',
};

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
  const definition = definitions[kind];
  const [records, setRecords] = useState<MasterRecord[]>([]);
  const [nextId, setNextId] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<LoadState>('loading');
  const [canEdit, setCanEdit] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');
  const [index, setIndex] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<FormValues | null>(null);
  const [editingId, setEditingId] = useState<string | undefined>();
  const [saving, setSaving] = useState(false);
  const { action, t } = useLocalSearchParams<{ action?: string; t?: string }>();
  const handledAction = useRef<string | null>(null);
  const mounted = useRef(false);
  const generation = useRef(0);
  const listRef = useRef<FlatList<MasterRecord>>(null);
  const searchRef = useRef<TextInput>(null);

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
    if (action !== 'new' || loadState !== 'ready' || !canEdit) return;
    const key = `${kind}-new-${t ?? ''}`;
    if (handledAction.current === key) return;
    handledAction.current = key;
    setEditingId(undefined);
    setForm(emptyForm(kind));
    setMessage(null);
  }, [action, t, loadState, canEdit, kind]);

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

  const save = async () => {
    if (!form || !canEdit || saving) return;
    if (!MASTER_DATA_WRITES_ENABLED) {
      setMessage('الحفظ غير مفعّل حتى مراجعة ونشر قواعد الحماية.');
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      await masterDataRepository().save(companyId, kind, form, editingId, user.uid);
      if (!mounted.current) return;
      setForm(null);
      refresh();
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

  // Partial Arabic-aware search (see ../searchText): «تشيبس» finds all
  // chips and «تشيبس ليز» narrows to the matching one.
  const visibleRecords = records.filter((record) => matchesSearch(
    [record.id, ...Object.values(record.values)]
      .filter((value) => typeof value === 'string').join(' '), search));
  const safeIndex = Math.min(index, Math.max(0, visibleRecords.length - 1));
  const currentRecord = visibleRecords[safeIndex];

  const header = (
    <>
      <ErpMaskHeader
        title={`${definition.icon} ${definition.title}`}
        actions={[
          { key: 'new', disabled: !canEdit || loadState !== 'ready',
            onPress: () => { setEditingId(undefined); setForm(emptyForm(kind)); setMessage(null); } },
          { key: 'save', disabled: !form || saving, onPress: () => void save() },
          { key: 'edit', disabled: !canEdit || !currentRecord || currentRecord.incomplete,
            onPress: () => {
              if (!currentRecord) return;
              setEditingId(currentRecord.id);
              setForm({ ...currentRecord.values });
              setMessage(null);
            } },
          { key: 'delete', label: 'حذف (تعطيل)', disabled: !canEdit || !currentRecord || currentRecord.incomplete,
            onPress: () => {
              if (!currentRecord) return;
              setEditingId(currentRecord.id);
              setForm({ ...currentRecord.values, status: 'inactive' });
              setMessage('الحذف النهائي ممنوع لحماية الفواتير. راجع الحالة «غير نشط» واضغط حفظ للتعطيل.');
            } },
          { key: 'search', onPress: () => {
              listRef.current?.scrollToOffset({ offset: 0, animated: true });
              searchRef.current?.focus();
            } },
          { key: 'print', onPress: () => {
              if (Platform.OS === 'web') globalThis.print?.();
              else Alert.alert('طباعة', 'الطباعة من نسخة الويب، أو شارك الفاتورة PDF من خانة المبيعات.');
            } },
        ]}
        tabs={kind === 'customers'
          ? [
            { label: 'البيانات الأساسية', active: true },
            { label: 'الديون', href: '/debts' },
            { label: 'المبيعات', href: '/sales?view=invoices' },
            { label: 'فاتورة جديدة', href: '/sales?view=new' },
          ]
          : kind === 'warehouses'
            ? [
              { label: 'البيانات الأساسية', active: true },
              { label: 'المخزون', href: '/sales?view=stock' },
              { label: 'المنتجات', href: '/master-data/products' },
              { label: 'المبيعات', href: '/sales?view=invoices' },
            ]
            : [
              { label: 'البيانات الأساسية', active: true },
              { label: 'المنتجات', href: '/master-data/products' },
              { label: 'المصروفات', href: '/expenses' },
              { label: 'المخزون', href: '/sales?view=stock' },
            ]}
      />
      <Text style={styles.intro}>بيانات الشركة الحالية فقط</Text>
      {kind === 'warehouses' && (
        <Text style={styles.notice}>المخازن معرّفة بشكل مستقل؛ كميات المخزون وحركات البيع والشراء ستُربط في المرحلة التالية.</Text>
      )}
      {!MASTER_DATA_WRITES_ENABLED && (
        <Text style={styles.notice}>العرض متاح؛ الحفظ متوقف إلى أن تُراجع قواعد الحماية وتُنشر بموافقتك.</Text>
      )}
      {loadState === 'ready' && !canEdit && <Text style={styles.notice}>صلاحيتك تتيح عرض البيانات فقط.</Text>}
      {loadState === 'ready' && canEdit && !form && (
        <Pressable accessibilityRole="button" style={styles.primaryButton} onPress={() => {
          setEditingId(undefined);
          setForm(emptyForm(kind));
          setMessage(null);
        }}>
          <Text style={styles.primaryButtonText}>+ إضافة {definition.singular}</Text>
        </Pressable>
      )}
      {form && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{editingId ? 'تعديل' : 'إضافة'} {definition.singular}</Text>
          {definition.fields.map((field) => (
            <View key={field.name} style={styles.field}>
              <Text style={styles.label}>{field.label}{field.required ? ' *' : ''}</Text>
              <TextInput
                accessibilityLabel={field.label}
                value={form[field.name] ?? ''}
                onChangeText={(text) => setForm((current) => current && { ...current, [field.name]: text })}
                keyboardType={field.numeric ? 'number-pad' : field.name === 'phoneNumber' ? 'phone-pad' : field.name === 'email' ? 'email-address' : 'default'}
                autoCapitalize={field.name === 'email' ? 'none' : 'sentences'}
                multiline={field.name === 'notes'}
                maxLength={field.maxLength}
                style={styles.input}
              />
            </View>
          ))}
          {kind === 'products' && (
            <Pressable accessibilityRole="button" style={styles.secondaryButton}
              onPress={() => setForm({ ...form, itemType: form.itemType === 'service' ? 'product' : 'service' })}>
              <Text style={styles.secondaryText}>
                النوع: {form.itemType === 'service' ? 'خدمة (بدون مخزون) ✂' : 'منتج (يخصم مخزون)'} — اضغط للتغيير
              </Text>
            </Pressable>
          )}
          {kind === 'customers' && <Text style={styles.muted}>الموظف المسؤول: يُسجّل تلقائياً عند الحفظ.</Text>}
          <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => setForm({ ...form, status: form.status === 'active' ? 'inactive' : 'active' })}>
            <Text style={styles.secondaryText}>الحالة: {form.status === 'active' ? 'نشط' : 'غير نشط'} (تغيير)</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !MASTER_DATA_WRITES_ENABLED || saving }}
            disabled={!MASTER_DATA_WRITES_ENABLED || saving} style={[styles.primaryButton, (!MASTER_DATA_WRITES_ENABLED || saving) && styles.disabled]} onPress={() => void save()}>
            <Text style={styles.primaryButtonText}>{saving ? 'جارٍ الحفظ...' : 'حفظ'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.secondaryButton} onPress={() => { setForm(null); setMessage(null); }}>
            <Text style={styles.secondaryText}>إلغاء</Text>
          </Pressable>
        </View>
      )}
      {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
      {loadState === 'loading' && <ActivityIndicator style={styles.loading} color="#246BFD" />}
      {loadState === 'error' && (
        <View style={styles.card}>
          <Text style={styles.error}>تعذر تحميل البيانات. تحقق من الاتصال أو الصلاحيات.</Text>
          <Pressable accessibilityRole="button" onPress={refresh} style={styles.secondaryButton}><Text style={styles.secondaryText}>إعادة المحاولة</Text></Pressable>
        </View>
      )}
      {loadState === 'ready' && records.length > 0 && (
        <TextInput
          ref={searchRef}
          accessibilityLabel="بحث في السجلات"
          value={search}
          onChangeText={(text) => { setSearch(text); setIndex(0); }}
          placeholder={`🔎 ابحث في ${definition.title} بالاسم أو الهاتف أو الرمز أو ID`}
          placeholderTextColor="#718096"
          style={styles.searchInput}
        />
      )}
      {loadState === 'ready' && records.length === 0 && <Text style={styles.notice}>لا توجد سجلات بعد. اضغط زر الإضافة أعلاه للبدء.</Text>}
      {loadState === 'ready' && records.length > 0 && visibleRecords.length === 0 && (
        <Text style={styles.notice}>لا توجد نتائج مطابقة للبحث.</Text>
      )}
    </>
  );

  return (
    <SafeAreaView style={styles.safe}>
      <FlatList
        ref={listRef}
        contentContainerStyle={styles.content}
        data={loadState === 'ready' && currentRecord ? [currentRecord] : []}
        keyExtractor={(item) => item.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        renderItem={({ item }) => {
          const primaryField = kind === 'customers'
            ? (item.values.creditLimit ? 'creditLimit' : 'phoneNumber')
            : kind === 'warehouses' ? 'code' : 'phoneNumber';
          const primaryDefinition = definition.fields.find((field) => field.name === primaryField);
          const tiles = definition.fields
            .filter((field) => field.name !== 'name' && field.name !== primaryField && item.values[field.name])
            .map((field) => ({
              icon: fieldIcons[field.name] ?? '📌',
              label: field.label,
              value: formatValue(field.name, item.values[field.name]),
            }));
          if (kind === 'customers') {
            tiles.push({ icon: '👤', label: 'آخر تعديل بواسطة', value: item.editorName ?? 'غير مسجل' });
          }
          return (
          <View style={styles.bigCard} accessibilityLabel="بطاقة سجل موحدة">
            <ErpRecordNav
              index={safeIndex}
              total={visibleRecords.length}
              recordId={item.id}
              hasMore={!!nextId}
              onFirst={() => setIndex(0)}
              onPrev={() => setIndex(Math.max(0, safeIndex - 1))}
              onLast={() => setIndex(Math.max(0, visibleRecords.length - 1))}
              onNext={() => {
                if (safeIndex < visibleRecords.length - 1) setIndex(safeIndex + 1);
                else void loadMore().then(() => setIndex(safeIndex + 1));
              }}
            />
            <View style={styles.idRow}>
              <Text style={[styles.statusPill, item.values.status === 'active' ? styles.statusActive : styles.statusInactive]}>
                {item.values.status === 'active' ? '● نشط' : '● غير نشط'}
              </Text>
              <Text style={styles.idPill}>ID: {item.id}</Text>
            </View>
            {item.incomplete && <Text style={styles.error}>بيانات هذا السجل غير مكتملة؛ يلزم التحقق منها قبل التعديل.</Text>}
            <View style={styles.hero}>
              <View style={styles.heroIconBox}>
                <Text style={styles.heroEmoji}>{definition.icon}</Text>
              </View>
              <View style={styles.primaryBox}>
                <Text style={styles.primaryLabel}>
                  {fieldIcons[primaryField] ?? '📌'} {primaryDefinition?.label ?? 'الأهم'}
                </Text>
                <Text style={styles.primaryValue}>{formatValue(primaryField, item.values[primaryField])}</Text>
              </View>
            </View>
            <Text style={styles.bigName}>{item.values.name || 'اسم غير متاح'}</Text>
            <Text style={styles.bigSubtitle}>{definition.singular}</Text>
            {tiles.length > 0 && (
              <View style={styles.tileGrid}>
                {tiles.map((tile) => (
                  <View key={tile.label} style={styles.tile}>
                    <Text style={styles.tileIcon}>{tile.icon}</Text>
                    <Text style={styles.tileLabel}>{tile.label}</Text>
                    <Text style={styles.tileValue}>{tile.value}</Text>
                  </View>
                ))}
              </View>
            )}
            {canEdit && !item.incomplete && (
              <Pressable accessibilityRole="button" onPress={() => {
                setEditingId(item.id);
                setForm({ ...item.values });
                setMessage(null);
                listRef.current?.scrollToOffset({ offset: 0, animated: true });
              }} style={styles.primaryButton}>
                <Text style={styles.primaryButtonText}>✏️ تعديل {definition.singular}</Text>
              </Pressable>
            )}
          </View>
          );
        }}
        ListFooterComponent={loadState === 'ready' && nextId ? (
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
  content: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20, paddingTop: 24, paddingBottom: 36 },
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
  error: { color: '#AF3131', textAlign: 'right', writingDirection: 'rtl', lineHeight: 20, marginTop: 10 },
  loading: { marginTop: 24 },

  navRow: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between',
    gap: 10, marginBottom: 14,
  },
  nextButton: {
    backgroundColor: '#246BFD', borderRadius: 12,
    paddingHorizontal: 20, paddingVertical: 13,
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
