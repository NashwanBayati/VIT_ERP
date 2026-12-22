import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';
import { definitions, emptyForm, MasterValidationError, type FormValues, type MasterKind } from './definitions';
import { MASTER_DATA_WRITES_ENABLED, masterDataRepository, type MasterRecord } from './repository';

type LoadState = 'loading' | 'ready' | 'error';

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

  // Partial search: every typed word must appear somewhere in the record
  // (name, phone, code, ID...), so «تشيبس» finds all chips and
  // «تشيبس ليز» narrows to the matching one.
  const visibleRecords = records.filter((record) => {
    const tokens = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return true;
    const haystack = [record.id, ...Object.values(record.values)]
      .filter((value) => typeof value === 'string')
      .join(' ').toLowerCase();
    const words = haystack.split(/\s+/).filter(Boolean);
    return tokens.every((token) => words.some((word) => word.startsWith(token)));
  });
  const safeIndex = Math.min(index, Math.max(0, visibleRecords.length - 1));
  const currentRecord = visibleRecords[safeIndex];

  const header = (
    <>
      <View style={styles.top}>
        <Pressable accessibilityRole="button" onPress={() => router.canGoBack() ? router.back() : router.replace('/')} style={styles.back}>
          <Text style={styles.backText}>الرئيسية ‹</Text>
        </Pressable>
        <Text style={styles.pageTitle}>{definition.icon} {definition.title}</Text>
      </View>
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
        renderItem={({ item }) => (
          <View style={styles.card}>
            <View style={styles.navRow}>
              <Pressable accessibilityRole="button" accessibilityLabel="السجل التالي"
                disabled={safeIndex >= visibleRecords.length - 1 && !nextId}
                onPress={() => {
                  if (safeIndex < visibleRecords.length - 1) setIndex(safeIndex + 1);
                  else void loadMore().then(() => setIndex(safeIndex + 1));
                }}
                style={[styles.nextButton,
                  safeIndex >= visibleRecords.length - 1 && !nextId && styles.disabled]}>
                <Text style={styles.nextButtonText}>التالي Next ›</Text>
              </Pressable>
              <Text style={styles.counter}>
                {visibleRecords.length > 0 ? `${safeIndex + 1} من ${visibleRecords.length}` : '0'}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="السجل السابق"
                disabled={safeIndex <= 0}
                onPress={() => setIndex(Math.max(0, safeIndex - 1))}
                style={[styles.prevButton, safeIndex <= 0 && styles.disabled]}>
                <Text style={styles.secondaryText}>‹ السابق</Text>
              </Pressable>
            </View>
            <Text style={styles.cardTitle}>{definition.icon} {item.values.name || 'اسم غير متاح'}</Text>
            <Text style={styles.detail}>
              ID: {item.id}{item.values.code ? ` · الكود: ${item.values.code}` : ''}
            </Text>
            {item.incomplete && <Text style={styles.error}>بيانات هذا السجل غير مكتملة؛ يلزم التحقق منها قبل التعديل.</Text>}
            {!item.incomplete && <Text style={styles.muted}>{item.values.status === 'active' ? 'نشط' : 'غير نشط'}</Text>}
            {kind === 'customers' && <Text style={styles.detail}>آخر تعديل بواسطة: {item.editorName ?? 'غير مسجل'}</Text>}
            {definition.fields.filter((field) => field.name !== 'name' && item.values[field.name]).map((field) => (
              <Text key={field.name} style={styles.detail}>{field.label}: {item.values[field.name]}</Text>
            ))}
            {canEdit && !item.incomplete && (
              <Pressable accessibilityRole="button" onPress={() => {
                setEditingId(item.id);
                setForm({ ...item.values });
                setMessage(null);
                listRef.current?.scrollToOffset({ offset: 0, animated: true });
              }} style={styles.secondaryButton}>
                <Text style={styles.secondaryText}>تعديل {definition.singular}</Text>
              </Pressable>
            )}
          </View>
        )}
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
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 15 },
  pageTitle: { color: '#14213D', fontSize: 23, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  intro: { color: '#718096', textAlign: 'right', marginTop: 8 },
  notice: { color: '#6E5B2C', backgroundColor: '#FFF6E5', borderRadius: 12, padding: 12, lineHeight: 21, textAlign: 'right', writingDirection: 'rtl', marginTop: 14 },
  card: { backgroundColor: '#FFFFFF', borderRadius: 16, borderColor: '#E8ECF3', borderWidth: 1, padding: 16, marginTop: 14 },
  cardTitle: { fontWeight: '700', color: '#14213D', fontSize: 17, textAlign: 'right', writingDirection: 'rtl' },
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
  nextButtonText: { color: '#FFFFFF', fontWeight: '900', fontSize: 16 },
  prevButton: {
    backgroundColor: '#E8F0FF', borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 13,
  },
  counter: { color: '#43516A', fontWeight: '800', fontSize: 15 },
  searchInput: {
    borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 12, padding: 13,
    color: '#14213D', textAlign: 'right', fontSize: 16,
    backgroundColor: '#FFFFFF', marginTop: 14,
  },
});
