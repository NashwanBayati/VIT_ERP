import { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, Alert, Linking, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router } from 'expo-router';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard, requestWorkspaceNavigation } from '../components/useWorkspaceDraftGuard';
import { RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { printRecord } from '../components/recordPrint';
import { useCompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import {
  salesRepository, SalesValidationError, type RecentSale,
} from '../sales/repository';

import {FinanceTenderPicker} from '../components/InvoiceFinanceControls';
import {FinanceCommandError,type Tender} from '../finance/commandClient';
import { canReadSalesWorkspace } from '../components/navigationModel';
import { accountingDate, addBaghdadDays, debtTiming } from '../finance/reporting';

const nf = new Intl.NumberFormat('en-US');

type CustomerDebt = {
  key: string;
  customerName: string;
  customerPhone?: string;
  total: number;
  invoices: RecentSale[];
  oldest?: Date;
  overdueTotal: number;
  overdueCount: number;
  dueSoonTotal: number;
  dueSoonCount: number;
};

function parseAmount(text: string): number {
  const normalized = text.replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  }).replace(/[,\s]/g, '');
  return /^\d+$/.test(normalized) ? Number(normalized) : Number.NaN;
}

function dateLabel(date?: Date): string {
  return date
    ? date.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' })
    : 'بدون تاريخ';
}

function normalizePhone(phone?: string): string {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.startsWith('0')) return `964${digits.slice(1)}`;
  return digits;
}

export function DebtsScreen() {
  const session = useCompanySession();
  const allowed = canReadSalesWorkspace(session.permissions);
  const [loaded, setLoaded] = useState<{ key: string; sales: RecentSale[]; state: 'ready' | 'error'; now: Date } | null>(null);
  const [branding, setBranding] = useState<{ companyId: string; name: string } | null>(null);
  const [initialNow] = useState(() => new Date());
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState('');

  const [payments, setPayments] = useState<Record<string, string>>({});
  const [paymentTenders,setPaymentTenders]=useState<Record<string,Tender|undefined>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const requestKey = `${session.companyId}:${session.user.uid}:${attempt}`;
  const current = loaded?.key === requestKey ? loaded : null;
  const reportNow = current?.now ?? initialNow;
  const companyName = branding?.companyId === session.companyId ? branding.name : '';
  const sales = current?.sales;
  const state = !allowed ? 'ready' : current?.state ?? 'loading';

  useEffect(() => {
    if (!allowed) return;
    let active = true;
    salesRepository().load(session.companyId, session.user.uid, true)
      .then((data) => { if (active) setLoaded({ key: requestKey, sales: data.sales, state: 'ready', now: new Date() }); })
      .catch(() => { if (active) setLoaded({ key: requestKey, sales: [], state: 'error', now: new Date() }); });
    companyRepository().branding(session.companyId)
      .then((brand) => { if (active) setBranding({ companyId: session.companyId, name: brand.name }); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [allowed, session.companyId, session.user.uid, requestKey]);

  const debts = useMemo<CustomerDebt[]>(() => {
    const groups = new Map<string, CustomerDebt>();
    for (const sale of sales ?? []) {
      if (sale.status !== 'posted' || sale.remainingAmount <= 0) continue;
      const key = sale.customerId ? `customer:${sale.customerId}` : `invoice:${sale.id}`;
      const group = groups.get(key) ?? {
        key,
        customerName: sale.customerId ? sale.customerName : `بدون عميل مسجل (${sale.invoiceNumber})`,
        customerPhone: sale.customerPhone,
        total: 0, invoices: [], oldest: undefined,
        overdueTotal: 0, overdueCount: 0, dueSoonTotal: 0, dueSoonCount: 0,
      };
      group.total += sale.remainingAmount;
      group.invoices.push(sale);
      if (sale.customerPhone) group.customerPhone = sale.customerPhone;
      const invoiceDate = accountingDate(sale);
      if (invoiceDate && (!group.oldest || invoiceDate < group.oldest)) {
        group.oldest = invoiceDate;
      }
      const timing = debtTiming(sale.dueDate, reportNow);
      if (timing === 'overdue') {
        group.overdueTotal += sale.remainingAmount;
        group.overdueCount += 1;
      } else if (timing === 'soon') {
        group.dueSoonTotal += sale.remainingAmount;
        group.dueSoonCount += 1;
      }
      groups.set(key, group);
    }
    const query = search.trim().toLowerCase();
    return [...groups.values()]
      .filter((group) => !query
        || group.customerName.toLowerCase().includes(query)
        || (group.customerPhone ?? '').includes(query))
      .sort((a, b) => {
        // Overdue first, then due soon, then oldest debt, then largest.
        if (b.overdueTotal !== a.overdueTotal) return b.overdueTotal - a.overdueTotal;
        if (b.dueSoonTotal !== a.dueSoonTotal) return b.dueSoonTotal - a.dueSoonTotal;
        const aOld = a.oldest?.getTime() ?? Number.MAX_SAFE_INTEGER;
        const bOld = b.oldest?.getTime() ?? Number.MAX_SAFE_INTEGER;
        if (aOld !== bOld) return aOld - bOld;
        return b.total - a.total;
      });
  }, [sales, search, reportNow]);

  const totals = useMemo(() => ({
    total: debts.reduce((sum, debt) => sum + debt.total, 0),
    overdueTotal: debts.reduce((sum, debt) => sum + debt.overdueTotal, 0),
    overdueCount: debts.reduce((sum, debt) => sum + debt.overdueCount, 0),
    dueSoonTotal: debts.reduce((sum, debt) => sum + debt.dueSoonTotal, 0),
    dueSoonCount: debts.reduce((sum, debt) => sum + debt.dueSoonCount, 0),
  }), [debts]);

  const scopedDebts = allowed && state === 'ready' ? debts.map(debt => ({ ...debt, id: debt.key })) : [];
  const workspace = useRecordWorkspace(scopedDebts, `${session.companyId}:${session.user.uid}:debts`);
  const selectedDebt = workspace.selected;
  const tab = selectedDebt ? workspace.tab : 'list';
  const canWrite = session.permissions.sales && state === 'ready';
  const fieldsFor = (debt: CustomerDebt) => [
    { label: 'العميل', value: debt.customerName },
    { label: 'الهاتف', value: debt.customerPhone ?? '—' },
    { label: 'المتبقي', value: nf.format(debt.total) + ' د.ع' },
    ...debt.invoices.map(sale => ({ label: sale.invoiceNumber,
      value: `${nf.format(sale.remainingAmount)} د.ع، الاستحقاق: ${dateLabel(sale.dueDate)}` })),
  ];
  const run = async (action: () => Promise<unknown>, ok: string, onSuccess?: () => void) => {
    if (busy || !canWrite) return;
    setBusy(true); setMessage(null); setSuccess(null);
    try {
      await action();
      onSuccess?.();
      setSuccess(ok);
      setAttempt((value) => value + 1);
    } catch (error) {
      setMessage((error instanceof SalesValidationError||error instanceof FinanceCommandError)
        ? error.message
        : 'تعذر تنفيذ العملية. تأكد أن قواعد Firebase الجديدة منشورة وصلاحيتك تتيح المبيعات.');
    } finally { setBusy(false); }
  };

  const remind = async (debt: CustomerDebt) => {
    const phone = normalizePhone(debt.customerPhone);
    const lines = [
      `مرحباً ${debt.customerName}،`,
      `تذكير من ${companyName.trim() || 'VIT'}: المبلغ المتبقي عليك ${nf.format(debt.total)} د.ع`,
      `من ${debt.invoices.length} فاتورة: ${debt.invoices.map((sale) => sale.invoiceNumber).join('، ')}`,
      'يرجى تسديد المبلغ عند الاستطاعة. شكراً لك.',
    ];
    const url = phone
      ? `https://wa.me/${phone}?text=${encodeURIComponent(lines.join('\n'))}`
      : `https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`;
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('واتساب', 'تعذر فتح واتساب. حاول مرة أخرى.');
    }
  };

  useWorkspaceDraftGuard(Object.values(payments).some(value => !!value.trim()), busy, () => { setPayments({}); setMessage(null); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={selectedDebt?.customerName}
          title="💰 ديون الزبائن"
          actions={[
            { key: 'new', label: 'فاتورة جديدة', disabled: !canWrite || busy, onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=new')) },
            { key: 'view', disabled: !selectedDebt, onPress: () => workspace.open() },
            { key: 'print', disabled: !selectedDebt,
              onPress: () => { if (selectedDebt) void printRecord('ديون العميل المحدد', fieldsFor(selectedDebt)); } },
          ]}
        />
      </View>
      <ScrollView key={tab} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">


        {!allowed && (
          <View style={styles.card}>
            <Text style={styles.notice}>
              صلاحيتك لا تشمل عرض المبيعات أو لوحة المعلومات، لذلك لا تظهر لك الديون.
            </Text>
          </View>
        )}

        {allowed && state === 'loading' && <ActivityIndicator color="#246BFD" style={styles.loading} />}
        {allowed && state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>تعذر تحميل الديون. تحقق من الاتصال والصلاحيات.</Text>
            <Pressable accessibilityRole="button" style={styles.secondary}
              onPress={() => setAttempt((value) => value + 1)}>
              <Text style={styles.secondaryText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        {allowed && state === 'ready' && (
          <>
            <View style={styles.alerts}>
              <View style={[styles.alertBox, styles.alertOverdue]}>
                <Text style={styles.alertValue}>{nf.format(totals.overdueTotal)} د.ع</Text>
                <Text style={styles.alertLabel}>
                  ديون متأخرة ({nf.format(totals.overdueCount)} فاتورة)
                </Text>
              </View>
              <View style={[styles.alertBox, styles.alertSoon]}>
                <Text style={styles.alertValue}>{nf.format(totals.dueSoonTotal)} د.ع</Text>
                <Text style={styles.alertLabel}>
                  تستحق خلال 3 أيام ({nf.format(totals.dueSoonCount)} فاتورة)
                </Text>
              </View>
              <View style={styles.alertBox}>
                <Text style={styles.alertValue}>{nf.format(totals.total)} د.ع</Text>
                <Text style={styles.alertLabel}>مجموع الديون ({nf.format(debts.length)} زبون)</Text>
              </View>
            </View>
            <Text style={styles.note}>
              التنبيهات داخل التطبيق فقط. القائمة محسوبة من آخر 50 فاتورة؛
              ديون أقدم من ذلك قد لا تظهر هنا بعد.
            </Text>

            <RecordTabs busy={busy} tab={tab} count={scopedDebts.length} detailsEnabled={!!selectedDebt}
              onList={workspace.list} onDetails={() => workspace.open()} detailsLabel="تفاصيل الديون" />
            {message && <Text style={styles.error}>{message}</Text>}
            {success && <Text style={styles.success}>{success}</Text>}
            {tab === 'list' && <>
              <TextInput accessibilityLabel="بحث في الديون" value={search}
                onChangeText={value => { setSearch(value); workspace.clear(); }}
                placeholder="ابحث باسم الزبون أو رقم الهاتف" placeholderTextColor="#8A94A6" style={styles.search} />
              <RecordTable disabled={busy} selectedId={selectedDebt?.id} onSelect={workspace.select}
                columns={[{ label: 'العميل', flex: 1.5 }, { label: 'المتبقي' }, { label: 'الحالة' }]}
                rows={scopedDebts.map(debt => ({ id: debt.id, label: debt.customerName,
                  cells: [{ value: debt.customerName, secondary: `${debt.invoices.length} فاتورة` },
                    { value: nf.format(debt.total) + ' د.ع' },
                    { value: debt.overdueTotal > 0 ? 'متأخر' : debt.dueSoonTotal > 0 ? 'يستحق قريباً' : 'قائم',
                      tone: debt.overdueTotal > 0 ? 'danger' : debt.dueSoonTotal > 0 ? 'warning' : 'neutral' }] }))} />
            </>}
            {tab === 'details' && selectedDebt && <SelectedRecord title={selectedDebt.customerName}
              subtitle={nf.format(selectedDebt.total) + ' د.ع'} index={workspace.index} total={scopedDebts.length}
              onMove={workspace.move} busy={busy} />}
            {(tab === 'details' && selectedDebt ? [selectedDebt] : []).map((debt) => (
              <View key={debt.key} style={[
                styles.card,
                debt.overdueTotal > 0 && styles.cardOverdue,
                debt.overdueTotal === 0 && debt.dueSoonTotal > 0 && styles.cardSoon,
              ]}>
                <View style={styles.debtTop}>
                  <Text style={styles.debtTotal}>{nf.format(debt.total)} د.ع</Text>
                  <View style={styles.debtInfo}>
                    <Text style={styles.customerName}>{debt.customerName}</Text>
                    <Text style={styles.meta}>
                      {nf.format(debt.invoices.length)} فاتورة · أقدم دين {dateLabel(debt.oldest)}
                      {debt.customerPhone ? ` · ${debt.customerPhone}` : ''}
                    </Text>
                    {debt.overdueTotal > 0 && (
                      <Text style={styles.overdueText}>
                        متأخر: {nf.format(debt.overdueTotal)} د.ع
                      </Text>
                    )}
                    {debt.dueSoonTotal > 0 && (
                      <Text style={styles.soonText}>
                        يستحق قريباً: {nf.format(debt.dueSoonTotal)} د.ع
                      </Text>
                    )}
                  </View>
                </View>

                {canWrite && <View style={styles.actions}>
                  <Pressable accessibilityRole="button" style={styles.whatsapp}
                    onPress={() => void remind(debt)}>
                    <Text style={styles.whatsappText}>تذكير واتساب</Text>
                  </Pressable>
                </View>}

                {debt.invoices.map((sale) => {
                  const overdue = debtTiming(sale.dueDate, reportNow) === 'overdue';
                  return (
                    <View key={sale.id} style={styles.invoice}>
                      <Text style={styles.invoiceTitle}>
                        {sale.invoiceNumber} — متبقي {nf.format(sale.remainingAmount)} د.ع
                      </Text>
                      <Text style={overdue ? styles.overdueText : styles.meta}>
                        تاريخ الفاتورة {dateLabel(accountingDate(sale))} · الاستحقاق {dateLabel(sale.dueDate)}
                        {overdue ? ' (متأخر)' : ''}
                      </Text>
                      <View style={styles.chips}>
                        {[
                          { label: 'استحقاق بعد 7 أيام', days: 7 },
                          { label: 'بعد 14 يوماً', days: 14 },
                          { label: 'بعد 30 يوماً', days: 30 },
                        ].map((option) => (
                          <Pressable key={option.days} accessibilityRole="button" disabled={busy || !canWrite}
                            style={styles.chip}
                            onPress={() => void run(
                              () => salesRepository().setDueDate(
                                session.companyId, session.user.uid, sale.id,
                                addBaghdadDays(new Date(), option.days),
                              ),
                              `تم تعيين استحقاق ${sale.invoiceNumber} بعد ${option.days} يوماً وحفظه في Firebase.`,
                            )}>
                            <Text style={styles.chipText}>{option.label}</Text>
                          </Pressable>
                        ))}
                        {sale.dueDate && (
                          <Pressable accessibilityRole="button" disabled={busy || !canWrite} style={styles.chip}
                            onPress={() => void run(
                              () => salesRepository().setDueDate(
                                session.companyId, session.user.uid, sale.id, null,
                              ),
                              `تم حذف تاريخ استحقاق ${sale.invoiceNumber}.`,
                            )}>
                            <Text style={styles.chipText}>بدون تاريخ</Text>
                          </Pressable>
                        )}
                      </View>
                      <FinanceTenderPicker value={paymentTenders[sale.id]} onChange={method=>setPaymentTenders(current=>({...current,[sale.id]:method}))} disabled={busy||!canWrite} />
                      <View style={styles.paymentRow}>
                        <Pressable accessibilityRole="button" disabled={busy || !canWrite || !paymentTenders[sale.id]} style={styles.primary}
                          onPress={() => void run(
                            () => salesRepository().receivePayment(
                              session.companyId, session.user.uid, sale.id,
                              parseAmount(payments[sale.id] ?? ''),paymentTenders[sale.id]!,
                            ),
                            `تم تسجيل دفعة على ${sale.invoiceNumber} وحفظها في Firebase.`,
                            () => {setPayments((current) => ({ ...current, [sale.id]: '' }));setPaymentTenders(current=>({...current,[sale.id]:undefined}));},
                          )}>
                          <Text style={styles.primaryText}>تسجيل دفعة</Text>
                        </Pressable>
                        <TextInput
                          accessibilityLabel={`دفعة على ${sale.invoiceNumber}`}
                          editable={!busy && canWrite}
                          value={payments[sale.id] ?? ''}
                          onChangeText={(value) => setPayments((current) => ({
                            ...current, [sale.id]: value,
                          }))}
                          keyboardType="number-pad"
                          placeholder={`من المتبقي ${nf.format(sale.remainingAmount)}`}
                          placeholderTextColor="#8A94A6"
                          style={styles.paymentInput}
                        />
                      </View>
                    </View>
                  );
                })}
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
  content: { width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 8, paddingBottom: 40 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  title: { color: '#14213D', fontSize: 20, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  alerts: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10 },
  alertBox: {
    flexGrow: 1, flexBasis: '30%', minWidth: 140, backgroundColor: '#FFFFFF',
    borderRadius: 16, borderColor: '#E8ECF3', borderWidth: 1, padding: 14, alignItems: 'center',
  },
  alertOverdue: { backgroundColor: '#FDECEA', borderColor: '#F3B8B2' },
  alertSoon: { backgroundColor: '#FFF4E0', borderColor: '#F2D5A0' },
  alertValue: { color: '#14213D', fontSize: 15, fontWeight: '900', textAlign: 'center' },
  alertLabel: { color: '#4A5568', fontSize: 11, fontWeight: '700', textAlign: 'center', marginTop: 4, writingDirection: 'rtl' },
  note: { color: '#8A94A6', fontSize: 10, textAlign: 'right', writingDirection: 'rtl', lineHeight: 17, marginTop: 8 },
  search: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, paddingHorizontal: 12,
    paddingVertical: 11, color: '#14213D', textAlign: 'right', fontSize: 14,
    backgroundColor: '#FFFFFF', marginTop: 14, marginBottom: 12,
  },
  card: { backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: '#E8ECF3', borderWidth: 1, padding: 16, marginBottom: 12 },
  cardOverdue: { borderColor: '#E5736B', borderWidth: 2 },
  cardSoon: { borderColor: '#E8A33D', borderWidth: 2 },
  debtTop: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 },
  debtInfo: { flex: 1 },
  customerName: { color: '#14213D', fontSize: 17, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  debtTotal: { color: '#C0394B', fontSize: 18, fontWeight: '900' },
  meta: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', marginTop: 5, lineHeight: 21, fontSize: 13, fontWeight: '700' },
  overdueText: { color: '#B3261E', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 5 },
  soonText: { color: '#A85B16', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 5 },
  actions: { flexDirection: 'row-reverse', gap: 10, marginTop: 12 },
  whatsapp: { flex: 1, backgroundColor: '#E4F8F1', borderRadius: 12, padding: 13, alignItems: 'center' },
  whatsappText: { color: '#12805C', fontWeight: '900' },
  secondary: { flex: 1, backgroundColor: '#E8F0FF', borderRadius: 12, padding: 13, alignItems: 'center', marginTop: 10 },
  secondaryText: { color: '#246BFD', fontWeight: '800' },
  invoice: { borderTopColor: '#E8ECF3', borderTopWidth: 1, marginTop: 14, paddingTop: 14 },
  invoiceTitle: { color: '#14213D', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: { backgroundColor: '#EEF4FF', borderColor: '#D8E0EB', borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  chipText: { color: '#246BFD', fontWeight: '700', fontSize: 12 },
  paymentRow: { flexDirection: 'row-reverse', gap: 10, marginTop: 12, alignItems: 'stretch' },
  paymentInput: {
    flex: 1, borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12,
    paddingHorizontal: 12, paddingVertical: 11, color: '#14213D', textAlign: 'right', fontSize: 14,
  },
  primary: { backgroundColor: '#246BFD', borderRadius: 12, paddingHorizontal: 18, justifyContent: 'center', alignItems: 'center' },
  primaryText: { color: '#FFFFFF', fontWeight: '900' },
  notice: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  error: { color: '#B3261E', textAlign: 'right', writingDirection: 'rtl', marginBottom: 12, lineHeight: 21 },
  success: { color: '#12805C', fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginBottom: 12, lineHeight: 21 },
  loading: { marginTop: 30 },
});
