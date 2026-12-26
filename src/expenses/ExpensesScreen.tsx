import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { PageContinuation } from '../components/PageContinuation';
import { mergeRows } from '../components/listPagination';
import type { RecurrencePlan } from './recurrencePlan';
import { listExpensePage, type ExpenseCursor } from './listRepository';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { DetailFields, RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { expenseCommands } from '../components/recordWorkspaceModel';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { printRecord } from '../components/recordPrint';
import { matchesSearch } from '../searchText';
import { useCompanySession } from '../session/CompanySession';
import {
  expensePeriodShare, nextExpenseDue, salesRepository, SalesValidationError,
  type ExpenseRecord, type ExpenseRecurrence,
} from '../sales/repository';

const nf = new Intl.NumberFormat('en-US');
const categories = ['إيجار', 'رواتب', 'نقل', 'كهرباء وماء', 'اشتراكات', 'تسويق', 'صيانة', 'عام'];
const recurrenceOptions: { key: ExpenseRecurrence; label: string }[] = [
  { key: 'once', label: 'مرة واحدة' },
  { key: 'daily', label: 'يومية' },
  { key: 'weekly', label: 'أسبوعية' },
  { key: 'monthly', label: 'شهرية' },
  { key: 'yearly', label: 'سنوية' },
  { key: 'custom', label: 'مخصص من صاحب الشركة' },
];
const recurrenceLabel = (expense: ExpenseRecord) => expense.recurrence === 'daily' ? '🔁 يومية'
  : expense.recurrence === 'weekly' ? '🔁 أسبوعية'
  : expense.recurrence === 'monthly' ? '🔁 شهرية'
  : expense.recurrence === 'yearly' ? '🔁 سنوية'
  : expense.recurrence === 'custom' ? `🔁 كل ${expense.intervalDays ?? ''} يوم`
  : expense.recurringFrom ? '🔁 تكرار مسجل' : '';

type Expense = ExpenseRecord;

function parseAmount(text: string): number {
  const normalized = text.replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  }).replace(/[,\s]/g, '');
  return /^\d+$/.test(normalized) ? Number(normalized) : Number.NaN;
}

export function ExpensesScreen() {
  const { companyId, user, permissions } = useCompanySession();
  // Do not carry pending expense rows or edited values into another tenant.
  return <CompanyExpensesForm key={JSON.stringify([companyId, user.uid])}
    companyId={companyId} userId={user.uid} canWrite={permissions.expenses} />;
}

function CompanyExpensesForm({ companyId, userId, canWrite }: { companyId: string; userId: string; canWrite: boolean }) {
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [next, setNext] = useState<ExpenseCursor | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const generation = useRef(0);
  const [loadResult, setLoadResult] = useState<{ attempt: number; state: 'ready' | 'error' } | null>(null);
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('عام');
  const [note, setNote] = useState('');
  const [recurrence, setRecurrence] = useState<ExpenseRecurrence>('once');
  const [editing, setEditing] = useState<Expense | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [intervalDays, setIntervalDays] = useState('30');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const state = loadResult?.attempt === attempt ? loadResult.state : 'loading';

  useEffect(() => {
    let active = true; generation.current += 1;
    // Listing is read-only. Recurrence templates are not posted merely by opening a page.
    listExpensePage(companyId).then(page => {
      if (!active) return;
      setMoreBusy(false);
      setExpenses(page.records); setNext(page.next);
      setLoadResult({ attempt, state: 'ready' });
    }).catch(() => { if (active) { setMoreBusy(false); setLoadResult({ attempt, state: 'error' }); } });
    return () => { active = false; generation.current += 1; };
  }, [companyId, attempt]);

  const loadMore = async () => {
    if (!next || moreBusy || busy || state !== 'ready') return;
    const request = generation.current; setMoreBusy(true); setMessage(null);
    try {
      const page = await listExpensePage(companyId, next);
      if (request !== generation.current) return;
      setExpenses(rows => mergeRows(rows, page.records, row => row.id)); setNext(page.next);
    } catch { if (request === generation.current) setMessage('تعذر تحميل الصفحة التالية. حاول مجدداً.'); }
    finally { if (request === generation.current) setMoreBusy(false); }
  };

  const totals = useMemo(() => ({
    // Share of this month only: a yearly expense counts amount/12 here,
    // a monthly one in full, daily/weekly/custom the elapsed-days share.
    monthTotal: expenses.reduce(
      (sum, expense) => sum + expensePeriodShare(expense, 'month'), 0),
    total: expenses.reduce((sum, expense) => sum + expense.amount, 0),
  }), [expenses]);

  const scopedExpenses = state === 'ready'
    ? expenses.filter(item => matchesSearch(`${item.title} ${item.category} ${item.note}`, search)) : [];
  const workspace = useRecordWorkspace(scopedExpenses, `${companyId}:${userId}:expenses`);
  const selectedExpense = workspace.selected;
  const tab = formOpen ? 'details' : selectedExpense ? workspace.tab : 'list';
  const commands = expenseCommands(!!selectedExpense, !!selectedExpense?.recurringFrom,
    canWrite && state === 'ready', busy || formOpen);
  const fieldsFor = (expense: Expense) => [
    { label: 'عنوان المصروف', value: expense.title },
    { label: 'المبلغ', value: nf.format(expense.amount) + ' د.ع' },
    { label: 'التصنيف', value: expense.category },
    { label: 'الفترة', value: recurrenceLabel(expense) || 'مرة واحدة' },
    { label: 'التاريخ', value: expense.createdAt?.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' }) ?? '—' },
    { label: 'حصة هذا الشهر', value: nf.format(expensePeriodShare(expense, 'month')) + ' د.ع' },
    { label: 'ملاحظة', value: expense.note || '—' },
    ...(expense.recurringFrom ? [{ label: 'المصدر', value: 'تكرار مسجل — يعدّل المصروف الأصلي فقط' }] : []),
  ];
  const startNew = () => {
    workspace.clear(); setFormOpen(true); setEditing(null); setTitle(''); setAmount('');
    setCategory('عام'); setRecurrence('once'); setIntervalDays('30'); setNote(''); setMessage(null); setSuccess(null);
  };
  const save = async () => {
    if (busy || !canWrite || !formOpen || state !== 'ready') return;
    setBusy(true);
    setMessage(null);
    setSuccess(null);
    try {
      const input = {
        title, amount: parseAmount(amount), category, note,
        recurrence, intervalDays: parseAmount(intervalDays),
      };
      const saved = editing
        ? await salesRepository().updateExpense(companyId, userId, editing.id, {
          ...input,
          startDate: editing.startDate ?? editing.occurrenceDate ?? editing.createdAt,
        })
        : await salesRepository().addExpense(companyId, userId, input);
      setExpenses((current) => [saved, ...current.filter((row) => row.id !== saved.id)]);
      setTitle('');
      setAmount('');
      setNote('');
      setEditing(null);
      setFormOpen(false); setSearch(''); workspace.open(saved.id);
      setSuccess(editing
        ? 'تم تعديل المصروف، والصافي الآن يحسب حصة فترته.'
        : recurrence === 'once'
          ? 'تم حفظ المصروف في قاعدة البيانات.'
          : 'تم حفظ قالب المصروف المتكرر وحصته المحاسبية. راجع التكرار المستحق لتسجيل الدفعات.');
    } catch (error) {
      setMessage(error instanceof SalesValidationError
        ? error.message
        : 'تعذر حفظ المصروف. تحقق من الاتصال والصلاحيات.');
    } finally {
      setBusy(false);
    }
  };

  const reviewRecurrence = async (expense: Expense) => {
    if (!canWrite || busy || expense.recurrence==='once' || expense.recurringFrom) return;
    const generationAtStart=generation.current;
    setBusy(true);setMessage(null);setSuccess(null);
    let plan:RecurrencePlan;
    try {
      plan=await salesRepository().previewRecurringExpense(companyId,expense.id);
    }catch(error){setMessage(error instanceof Error?error.message:'تعذر مراجعة التكرار.');return;}
    finally{setBusy(false);}
    if(generationAtStart!==generation.current)return;
    if(!plan.pending.length){setSuccess('لا توجد دفعات تكرار مستحقة غير مسجلة.');return;}
    const dates=plan.pending.map(row=>row.date);
    confirmRecordAction('مراجعة التكرار المستحق',
      `تسجيل ${dates.length} دفعة مستحقة من ${dates[0]} إلى ${dates[dates.length-1]} بمبلغ ${nf.format(plan.template.amount)} د.ع لكل دفعة.${plan.hasMore?' توجد دفعات إضافية تحتاج مراجعة لاحقة.':''}`,
      ()=>{if(generationAtStart!==generation.current)return;setBusy(true);void salesRepository().confirmRecurringExpense(companyId,userId,plan)
        .then(count=>{setSuccess(`تم تسجيل ${count} دفعة جديدة مؤكدة. لا تتكرر الدفعات السابقة.`);setAttempt(v=>v+1);})
        .catch(error=>setMessage(error instanceof Error?error.message:'تعذر تسجيل التكرار. راجع السجل.'))
        .finally(()=>setBusy(false));});
  };
  const startEdit = (expense: Expense) => {
    if (!canWrite || expense.recurringFrom || busy) return;
    workspace.open(expense.id); setFormOpen(true);
    setEditing(expense);
    setTitle(expense.title);
    setAmount(String(expense.amount));
    setCategory(expense.category);
    setNote(expense.note);
    setRecurrence(expense.recurrence);
    setIntervalDays(String(expense.intervalDays ?? 30));
    setMessage(null);
    setSuccess('عدّل فترة المصروف (يومية/شهرية/سنوية) ثم احفظ.');
  };

  useWorkspaceDraftGuard(formOpen, busy, () => { setFormOpen(false); setEditing(null); setMessage(null); workspace.list(); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={selectedExpense?.title}
          title="💸 المصروفات"
          actions={formOpen ? [
            { key: 'save', disabled: busy || !canWrite, label: busy ? 'جارٍ الحفظ...' : 'حفظ', onPress: () => void save() },
            { key: 'cancel', disabled: busy, onPress: () => { setEditing(null); setFormOpen(false); if (!selectedExpense) workspace.list(); } },
          ] : [
            { key: 'new', label: 'مصروف جديد', disabled: !commands.create, onPress: startNew },
            { key: 'view', disabled: !commands.view, onPress: () => workspace.open() },
            { key: 'edit', disabled: !commands.edit, onPress: () => { if (selectedExpense) startEdit(selectedExpense); } },
            { key: 'print', disabled: !commands.print, onPress: () => { if (selectedExpense) void printRecord('بيانات المصروف', fieldsFor(selectedExpense)); } },
          ]}
        />
      </View>
      <ScrollView key={`${tab}:${formOpen ? 'form' : 'record'}`} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">

        <Text style={styles.intro}>اختر مصروفاً ثم اعرضه أو عدّله. لا يسمح بحذف المصروفات المسجلة لحماية حسابات الربح. لا تُسجل دفعات التكرار تلقائياً؛ افتح المصروف المتكرر وراجع المستحق قبل التأكيد.</Text>

        <View style={styles.summary}>
          <View style={styles.summaryBox}>
            <Text style={styles.summaryValue}>{next || state !== 'ready' ? '—' : `${nf.format(totals.monthTotal)} د.ع`}</Text>
            <Text style={styles.summaryLabel}>{next ? 'إجمالي الشهر غير مكتمل — حمّل باقي السجلات' : 'حصة مصروفات هذا الشهر'}</Text>
          </View>
          <View style={styles.summaryBox}>
            <Text style={styles.summaryValue}>{nf.format(expenses.length)}</Text>
            <Text style={styles.summaryLabel}>مصروف محمّل</Text>
          </View>
        </View>

        {success && <Text style={styles.success}>{success}</Text>}
        {message && <Text style={styles.error}>{message}</Text>}

        <RecordTabs busy={busy} tab={tab} count={scopedExpenses.length} detailsEnabled={!!selectedExpense || formOpen}
          listEnabled={!formOpen} onList={workspace.list} onDetails={() => workspace.open()} />
        {formOpen && <View style={styles.card}>
          <Text style={styles.cardTitle}>{editing ? 'تعديل مصروف' : 'إضافة مصروف'}</Text>
          <Text style={styles.label}>عنوان المصروف *</Text>
          <TextInput value={title} editable={!busy} onChangeText={setTitle}
            placeholder="مثال: إيجار المحل" placeholderTextColor="#718096" style={styles.input} />
          <Text style={styles.label}>المبلغ (د.ع) *</Text>
          <TextInput value={amount} editable={!busy} onChangeText={setAmount} keyboardType="number-pad"
            placeholder="مثال: 250000" placeholderTextColor="#718096" style={styles.input} />
          <Text style={styles.label}>التصنيف</Text>
          <View style={styles.chips}>
            {categories.map((item) => (
              <Pressable key={item} accessibilityRole="button"
                accessibilityState={{ selected: category === item, disabled: busy }} disabled={busy}
                onPress={() => setCategory(item)}
                style={[styles.chip, category === item && styles.chipActive]}>
                <Text style={[styles.chipText, category === item && styles.chipTextActive]}>{item}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.label}>فترة المصروف (لحساب الصافي)</Text>
          <View style={styles.chips}>
            {recurrenceOptions.map((option) => (
              <Pressable key={option.key} accessibilityRole="button"
                accessibilityState={{ selected: recurrence === option.key, disabled: busy }} disabled={busy}
                onPress={() => setRecurrence(option.key)}
                style={[styles.chip, recurrence === option.key && styles.chipActive]}>
                <Text style={[styles.chipText, recurrence === option.key && styles.chipTextActive]}>
                  {option.label}
                </Text>
              </Pressable>
            ))}
          </View>
          {recurrence === 'custom' && (
            <>
              <Text style={styles.label}>يتكرر كل كم يوم؟ (يحدده صاحب الشركة)</Text>
              <TextInput value={intervalDays} editable={!busy} onChangeText={setIntervalDays} keyboardType="number-pad"
                placeholder="مثال: 10" placeholderTextColor="#718096" style={styles.input} />
            </>
          )}
          {recurrence !== 'once' && (
            <Text style={styles.hint}>
              الصافي يحسب حصة الفترة: السنوية ÷ 12 بالشهر، والشهرية كاملة بالشهر،
              واليومية/الأسبوعية بحصة الأيام المنقضية. مثال: إيجار المحل شهري،
              واشتراك سنوي يُقسَّم على الأشهر. الموعد القادم:{' '}
              {nextExpenseDue(new Date(), recurrence, parseAmount(intervalDays) || 0, 1)
                .toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', dateStyle: 'medium' })}
            </Text>
          )}
          <Text style={styles.label}>ملاحظة</Text>
          <TextInput value={note} editable={!busy} onChangeText={setNote}
            placeholder="ملاحظة اختيارية" placeholderTextColor="#718096" style={styles.input} />
        </View>}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{tab === 'list' ? 'قائمة المصروفات' : 'المصروف المحدد'}</Text>
          {state === 'loading' && <ActivityIndicator color="#246BFD" style={styles.loading} />}
          {state === 'error' && (
            <>
              <Text style={styles.error}>تعذر تحميل المصروفات.</Text>
              <Pressable accessibilityRole="button" style={styles.retry}
                onPress={() => setAttempt((value) => value + 1)}>
                <Text style={styles.retryText}>إعادة المحاولة</Text>
              </Pressable>
            </>
          )}
          {state === 'ready' && tab === 'list' && <>
            <TextInput value={search} onChangeText={value => { setSearch(value); workspace.clear(); }}
              accessibilityLabel="بحث في المصروفات" placeholder="بحث في المصروفات المحمّلة" style={styles.input} />
            <RecordTable disabled={busy} selectedId={selectedExpense?.id} onSelect={workspace.select}
              columns={[{ label: 'المصروف', flex: 1.5 }, { label: 'المبلغ' }, { label: 'الفترة' }]}
              rows={scopedExpenses.map(item => ({ id: item.id, label: item.title,
                cells: [{ value: item.title, secondary: item.category }, { value: nf.format(item.amount) + ' د.ع' },
                  { value: recurrenceLabel(item) || 'مرة واحدة', tone: item.recurringFrom ? 'neutral' : 'good' }] }))} />
            <PageContinuation shown={scopedExpenses.length} loaded={expenses.length} searching={!!search.trim()}
              hasMore={!!next} busy={busy || moreBusy} onMore={() => void loadMore()} />
          </>}
          {state === 'ready' && tab === 'details' && !formOpen && selectedExpense && <>
            <SelectedRecord title={selectedExpense.title} subtitle={selectedExpense.category} index={workspace.index}
              total={scopedExpenses.length} onMove={workspace.move} busy={busy} />
            <DetailFields fields={fieldsFor(selectedExpense)} />
            {selectedExpense.recurrence!=='once'&&!selectedExpense.recurringFrom&&canWrite&&
              <Pressable accessibilityRole="button" disabled={busy} style={[styles.save,busy&&styles.disabled]} onPress={()=>void reviewRecurrence(selectedExpense)}>
                <Text style={styles.saveText}>مراجعة وتسجيل التكرار المستحق</Text>
              </Pressable>}
          </>}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#EEF2F8' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 8, paddingBottom: 32 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  back: { backgroundColor: '#EEF4FF', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10 },
  backText: { color: '#246BFD', fontWeight: '800' },
  title: { color: '#14213D', fontSize: 21, fontWeight: '900', textAlign: 'right' },
  intro: { color: '#718096', textAlign: 'right', marginTop: 8 },
  summary: { flexDirection: 'row-reverse', gap: 12, marginTop: 18 },
  summaryBox: { flex: 1, backgroundColor: '#1D5FE0', borderRadius: 18, padding: 18, alignItems: 'center' },
  summaryValue: { color: '#fff', fontSize: 19, fontWeight: '900' },
  summaryLabel: { color: '#D9E5FF', fontSize: 11, marginTop: 4 },
  card: { backgroundColor: '#fff', borderRadius: 20, padding: 18, marginTop: 16, borderColor: '#E8ECF3', borderWidth: 1 },
  cardTitle: { color: '#14213D', fontSize: 16, fontWeight: '900', textAlign: 'right' },
  label: { color: '#263853', fontWeight: '700', textAlign: 'right', marginTop: 16, marginBottom: 8 },
  input: { borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 12, padding: 13, color: '#14213D', textAlign: 'right', fontSize: 14, backgroundColor: '#F6F8FC' },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  chip: { backgroundColor: '#EEF4FF', borderRadius: 999, paddingHorizontal: 14, paddingVertical: 9 },
  chipActive: { backgroundColor: '#246BFD' },
  chipText: { color: '#246BFD', fontWeight: '700' },
  chipTextActive: { color: '#fff' },
  save: { backgroundColor: '#246BFD', borderRadius: 12, padding: 15, marginTop: 18, alignItems: 'center' },
  saveText: { color: '#fff', fontWeight: '900', fontSize: 14 },
  disabled: { opacity: 0.5 },
  success: { color: '#0B6B4F', backgroundColor: '#E4F8F1', borderRadius: 10, padding: 12, textAlign: 'right', marginTop: 14, fontWeight: '700' },
  error: { color: '#B3261E', backgroundColor: '#FDECEA', borderRadius: 10, padding: 12, textAlign: 'right', marginTop: 14 },
  loading: { margin: 24 },
  retry: { backgroundColor: '#EEF4FF', borderRadius: 10, padding: 12, marginTop: 12, alignItems: 'center' },
  retryText: { color: '#246BFD', fontWeight: '800' },
  empty: { color: '#718096', textAlign: 'right', marginTop: 12 },
  hint: { color: '#43516A', textAlign: 'right', marginTop: 10, lineHeight: 20 },
  row: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', gap: 12, borderBottomColor: '#E8ECF3', borderBottomWidth: 1, paddingHorizontal: 10, paddingVertical: 14 },
  rowAlt: { backgroundColor: '#F8FAFE' },
  rowInfo: { flex: 1 },
  rowTitle: { color: '#14213D', fontSize: 15, fontWeight: '800', textAlign: 'right' },
  rowMeta: { color: '#43516A', fontSize: 12, fontWeight: '700', marginTop: 4, textAlign: 'right', lineHeight: 19 },
  rowAmount: { color: '#C0394B', fontSize: 16, fontWeight: '900' },
});
