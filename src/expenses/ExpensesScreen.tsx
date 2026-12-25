import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { ErpMaskHeader } from '../components/ErpMask';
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
  : expense.recurringFrom ? '🔁 تكرار تلقائي' : '';

type Expense = ExpenseRecord;

function parseAmount(text: string): number {
  const normalized = text.replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  }).replace(/[,\s]/g, '');
  return /^\d+$/.test(normalized) ? Number(normalized) : Number.NaN;
}

export function ExpensesScreen() {
  const { companyId, user } = useCompanySession();
  // Do not carry pending expense rows or edited values into another tenant.
  return <CompanyExpensesForm key={JSON.stringify([companyId, user.uid])}
    companyId={companyId} userId={user.uid} />;
}

function CompanyExpensesForm({ companyId, userId }: { companyId: string; userId: string }) {
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [loadResult, setLoadResult] = useState<{ attempt: number; state: 'ready' | 'error' } | null>(null);
  const [title, setTitle] = useState('');
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('عام');
  const [note, setNote] = useState('');
  const [recurrence, setRecurrence] = useState<ExpenseRecurrence>('once');
  const [editing, setEditing] = useState<Expense | null>(null);
  const [intervalDays, setIntervalDays] = useState('30');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const state = loadResult?.attempt === attempt ? loadResult.state : 'loading';

  useEffect(() => {
    let active = true;
    salesRepository().loadExpenses(companyId)
      .then(async (loaded) => {
        if (!active) return loaded;
        const created = await salesRepository()
          .processRecurringExpenses(companyId, userId, loaded).catch(() => 0);
        return created > 0 ? salesRepository().loadExpenses(companyId) : loaded;
      })
      .then((rows) => {
        if (!active) return;
        // Keep just-saved expenses that the server query has not caught up
        // with yet, so totals never lag one step behind a save.
        setExpenses((current) => {
          const local = new Map(current.map((row) => [row.id, row]));
          const merged = rows.map((row) => row.createdAt ? row
            : { ...row, createdAt: local.get(row.id)?.createdAt ?? new Date() });
          const known = new Set(rows.map((row) => row.id));
          const pending = current.filter((row) => !known.has(row.id));
          return [...pending, ...merged].sort((a, b) =>
            (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
        });
        setLoadResult({ attempt, state: 'ready' });
      })
      .catch(() => { if (active) setLoadResult({ attempt, state: 'error' }); });
    return () => { active = false; };
  }, [companyId, userId, attempt]);

  const totals = useMemo(() => ({
    // Share of this month only: a yearly expense counts amount/12 here,
    // a monthly one in full, daily/weekly/custom the elapsed-days share.
    monthTotal: expenses.reduce(
      (sum, expense) => sum + expensePeriodShare(expense, 'month'), 0),
    total: expenses.reduce((sum, expense) => sum + expense.amount, 0),
  }), [expenses]);

  const save = async () => {
    if (busy) return;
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
      setSuccess(editing
        ? 'تم تعديل المصروف، والصافي الآن يحسب حصة فترته.'
        : recurrence === 'once'
          ? 'تم حفظ المصروف في قاعدة البيانات.'
          : 'تم حفظ المصروف المتكرر، وسيُسجَّل تلقائياً كل مرة يحين موعده.');
    } catch (error) {
      setMessage(error instanceof SalesValidationError
        ? error.message
        : 'تعذر حفظ المصروف. تحقق من الاتصال والصلاحيات.');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (expense: Expense) => {
    if (expense.recurringFrom) return;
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

  return (
    <SafeAreaView style={styles.safe}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <ErpMaskHeader
          title="💸 المصروفات"
          actions={[
            { key: 'new', onPress: () => { setTitle(''); setAmount(''); setNote(''); setRecurrence('once'); setEditing(null); } },
            { key: 'save', disabled: busy, onPress: () => void save() },
            { key: 'search', label: 'بحث (تحديث)', onPress: () => setAttempt((v) => v + 1) },
            { key: 'print', onPress: () => { if (Platform.OS === 'web') globalThis.print?.(); } },
          ]}
        />
        <Text style={styles.intro}>سجّل المصروفات وحدّد فترتها (يومية/أسبوعية/شهرية/سنوية) حتى يطلع صافي الربح صح. اضغط أي مصروف لتعديل فترته.</Text>

        <View style={styles.summary}>
          <View style={styles.summaryBox}>
            <Text style={styles.summaryValue}>{nf.format(totals.monthTotal)} د.ع</Text>
            <Text style={styles.summaryLabel}>حصة مصروفات هذا الشهر</Text>
          </View>
          <View style={styles.summaryBox}>
            <Text style={styles.summaryValue}>{nf.format(expenses.length)}</Text>
            <Text style={styles.summaryLabel}>مصروف مسجل</Text>
          </View>
        </View>

        {success && <Text style={styles.success}>{success}</Text>}
        {message && <Text style={styles.error}>{message}</Text>}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{editing ? 'تعديل مصروف' : 'إضافة مصروف'}</Text>
          <Text style={styles.label}>عنوان المصروف *</Text>
          <TextInput value={title} onChangeText={setTitle}
            placeholder="مثال: إيجار المحل" placeholderTextColor="#718096" style={styles.input} />
          <Text style={styles.label}>المبلغ (د.ع) *</Text>
          <TextInput value={amount} onChangeText={setAmount} keyboardType="number-pad"
            placeholder="مثال: 250000" placeholderTextColor="#718096" style={styles.input} />
          <Text style={styles.label}>التصنيف</Text>
          <View style={styles.chips}>
            {categories.map((item) => (
              <Pressable key={item} accessibilityRole="button"
                accessibilityState={{ selected: category === item }}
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
                accessibilityState={{ selected: recurrence === option.key }}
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
              <TextInput value={intervalDays} onChangeText={setIntervalDays} keyboardType="number-pad"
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
          <TextInput value={note} onChangeText={setNote}
            placeholder="ملاحظة اختيارية" placeholderTextColor="#718096" style={styles.input} />
          <Pressable accessibilityRole="button" disabled={busy}
            onPress={() => void save()} style={[styles.save, busy && styles.disabled]}>
            <Text style={styles.saveText}>{busy ? 'جارٍ الحفظ...' : editing ? 'حفظ التعديل' : 'حفظ المصروف'}</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>آخر المصروفات</Text>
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
          {state === 'ready' && expenses.length === 0 && (
            <Text style={styles.empty}>لا توجد مصروفات مسجلة بعد.</Text>
          )}
          {expenses.map((expense, index) => (
            <Pressable key={expense.id} accessibilityRole="button"
              accessibilityLabel={`تعديل مصروف ${expense.title}`}
              onPress={() => startEdit(expense)}
              style={[styles.row, index % 2 === 1 && styles.rowAlt]}>
              <View style={styles.rowInfo}>
                <Text style={styles.rowTitle}>{expense.title}</Text>
                <Text style={styles.rowMeta}>
                  {expense.category}
                  {recurrenceLabel(expense) ? ` · ${recurrenceLabel(expense)}` : ''}
                  {expense.createdAt
                    ? ` · ${expense.createdAt.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', dateStyle: 'medium' })}`
                    : ''}
                  {expense.note ? ` · ${expense.note}` : ''}
                  {expense.recurrence !== 'once' && !expense.recurringFrom
                    ? ` · حصة هذا الشهر: ${nf.format(expensePeriodShare(expense, 'month'))} د.ع`
                    : ''}
                </Text>
              </View>
              <Text style={styles.rowAmount}>{nf.format(expense.amount)} د.ع</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 820, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 22, paddingBottom: 32 },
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
