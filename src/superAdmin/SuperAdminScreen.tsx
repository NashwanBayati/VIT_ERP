import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { DirectSearchPanel, useDirectSearch } from '../components/DirectSearchPanel';
import { PageContinuation } from '../components/PageContinuation';
import { mergeRows } from '../components/listPagination';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { printRecord } from '../components/recordPrint';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { matchesSearch } from '../searchText';
import { useCompanySession } from '../session/CompanySession';
import {
  superAdminRepository, type CompanyLicense, type Pricing,
} from './repository';
import { supportRepository, type SupportMessage } from '../support/repository';

const nf = new Intl.NumberFormat('en-US');

function dateLabel(date?: Date): string {
  return date
    ? date.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' })
    : '—';
}

// Monthly price from the current pricing table. Worker counts that are not
// in the table return null ("غير محسوم") instead of inventing a price.
function monthlyPrice(pricing: Pricing | null, workerLimit: number): number | null {
  if (!pricing || !Number.isSafeInteger(workerLimit) || workerLimit < 0) return null;
  const addon = workerLimit === 0 ? 0
    : workerLimit === 1 ? pricing.oneWorkerMonthly
    : workerLimit === 2 ? pricing.twoWorkersMonthly
    : workerLimit === 5 ? pricing.fiveWorkersMonthly
    : workerLimit === 6 ? pricing.sixWorkersMonthly
    : null;
  return addon === null ? null : pricing.managerMonthly + addon;
}

export function SuperAdminScreen() {
  const session = useCompanySession();
  return <ScopedSuperAdmin key={session.user.uid} />;
}

function ScopedSuperAdmin() {
  const session = useCompanySession();
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [companies, setCompanies] = useState<CompanyLicense[]>([]);
  const [companyNext, setCompanyNext] = useState<string | null>(null);
  const [inboxNext, setInboxNext] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const generation = useRef(0);
  const [pricing, setPricing] = useState<Pricing | null>(null);
  const [months, setMonths] = useState<Record<string, string>>({});
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [supportMessages, setSupportMessages] = useState<SupportMessage[]>([]);
  const [supportReplies, setSupportReplies] = useState<Record<string, string>>({});
  const [loadingData, setLoadingData] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const direct = useDirectSearch(`${session.user.uid}:${attempt}`);
  const [savingLicense, setSavingLicense] = useState(false);
  const [licenseEditId, setLicenseEditId] = useState<string | null>(null);

  useEffect(() => {
    let active = true; generation.current += 1;
    superAdminRepository().isSuperAdmin(session.user.uid).then(async (ok) => {
      if (!active) return;
      setMoreBusy(false);
      setAllowed(ok);
      if (!ok) { setCompanies([]); setSupportMessages([]); setCompanyNext(null); setInboxNext(null); return; }
      setLoadingData(true); setDataError(null);
      const [rowsR, pricesR, inboxR] = await Promise.allSettled([
        superAdminRepository().companies(),
        superAdminRepository().pricing(),
        supportRepository().inbox(),
      ]);
      if (!active) return;
      setLoadingData(false);
      if (rowsR.status === 'fulfilled') { setCompanies(rowsR.value.records); setCompanyNext(rowsR.value.next); }
      if (pricesR.status === 'fulfilled') setPricing(pricesR.value);
      if (inboxR.status === 'fulfilled') { setSupportMessages(inboxR.value.records); setInboxNext(inboxR.value.next); }
      const failed = [rowsR, pricesR, inboxR].find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
      if (failed) setDataError(`تعذر تحميل بعض بيانات Super Admin (${(failed.reason as { code?: string })?.code ?? 'خطأ'}). تحقق من نشر قواعد Firebase.`);
    }).catch(() => { if (active) setAllowed(false); });
    return () => { active = false; generation.current += 1; };
  }, [session.user.uid, attempt]);

  const loadMore = async (target: 'companies' | 'inbox') => {
    if (!allowed || loadingData || savingLicense || moreBusy || direct.busy) return;
    const request = generation.current; setMoreBusy(true); setDataError(null);
    try {
      if (target === 'companies' && companyNext) {
        const page = await superAdminRepository().companies(companyNext);
        if (request === generation.current) { setCompanies(rows => mergeRows(rows, page.records, row => row.id)); setCompanyNext(page.next); }
      } else if (target === 'inbox' && inboxNext) {
        const page = await supportRepository().inbox(inboxNext);
        if (request === generation.current) {
          setSupportMessages(rows => mergeRows(rows, page.records, row => `${row.companyId}:${row.id}`)
            .sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)));
          setInboxNext(page.next);
        }
      }
    } catch { if (request === generation.current) setDataError('تعذر تحميل الصفحة التالية. حاول مجدداً.'); }
    finally { if (request === generation.current) setMoreBusy(false); }
  };
  const replySupport = async (companyId: string, companyName: string) => {
    const text = (supportReplies[companyId] ?? '').trim();
    if (!text) return;
    try {
      await supportRepository().send(companyId, {
        companyName,
        authorUid: session.user.uid,
        authorName: 'دعم VIT',
        text,
      }, true);
      setSupportReplies((current) => ({ ...current, [companyId]: '' }));
      setMessage(`تم إرسال الرد إلى ${companyName} داخل البرنامج.`);
      setAttempt((value) => value + 1);
    } catch {
      setMessage('تعذر إرسال الرد. تأكد أن قواعد Firebase الجديدة منشورة.');
    }
  };

  const scopedCompanies = allowed && !loadingData ? companies.filter(company => matchesSearch(`${company.name} ${company.id}`, search)) : [];
  const workspace = useRecordWorkspace(scopedCompanies, `${session.user.uid}:licenses`);
  const selectedCompany = workspace.selected;
  const tab = selectedCompany ? workspace.tab : 'list';
  const selectedCompanyId = tab === 'details' ? selectedCompany?.id : undefined;
  useEffect(() => {
    if (!allowed || !selectedCompanyId) return;
    let active = true;
    superAdminRepository().workerCount(selectedCompanyId).then(count => {
      if (active) setCompanies(rows => rows.map(row => row.id === selectedCompanyId ? { ...row, workerCount: count } : row));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [allowed, selectedCompanyId]);
  const fieldsFor = (company: CompanyLicense) => [
    { label: 'الشركة', value: company.name },
    { label: 'معرف الشركة', value: company.id },
    { label: 'تاريخ التسجيل', value: dateLabel(company.createdAt) },
    { label: 'نهاية التجربة', value: dateLabel(company.trialEndsAt) },
    { label: 'الحالة', value: company.licenseStatus },
    { label: 'نهاية الترخيص', value: dateLabel(company.licenseEndsAt) },
    { label: 'عدد العمال المسموح', value: nf.format(company.workerLimit) },
  ];
  const activate = async (company: CompanyLicense) => {
    if (!allowed || loadingData || savingLicense || company.id !== licenseEditId) return;
    const monthCount = Number(months[company.id] ?? '12');
    const workerLimit = Number(limits[company.id] ?? String(company.workerLimit || 1));
    if (!Number.isSafeInteger(monthCount) || monthCount <= 0
      || !Number.isSafeInteger(workerLimit) || workerLimit < 0) {
      setMessage('أدخل مدة وعدد عمال صحيحين.');
      return;
    }
    setSavingLicense(true);
    try {
      await superAdminRepository().activate(
        company.id, session.user.uid, monthCount, workerLimit,
      );
      setLicenseEditId(null);
      setMessage(`تم تفعيل ترخيص ${company.name} وسُجل في سجل التدقيق.`);
      setAttempt((value) => value + 1);
    } catch {
      setMessage('تعذر التفعيل. تأكد أن قواعد Firebase الجديدة منشورة وصلاحية Super Admin مفعلة لحسابك.');
    } finally { setSavingLicense(false); }
  };

  const cancelLicense = () => {
    if (licenseEditId) {
      const id = licenseEditId;
      setMonths(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
      setLimits(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)));
    }
    setLicenseEditId(null);
  };
  useWorkspaceDraftGuard(!!licenseEditId || Object.values(supportReplies).some(value => !!value.trim()),
    savingLicense, () => { cancelLicense(); setSupportReplies({}); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={selectedCompany?.name}
          title="👑 Super Admin — تراخيص VIT"
          actions={[
            { key: 'view', disabled: !selectedCompany || !!licenseEditId, onPress: () => workspace.open() },
            { key: 'edit', label: 'الترخيص', disabled: !selectedCompany || savingLicense || !!licenseEditId, onPress: () => { if (!selectedCompany) return; workspace.open(); setLicenseEditId(selectedCompany.id); } },
            { key: 'print', disabled: !selectedCompany || !!licenseEditId || savingLicense, onPress: () => {
              if (selectedCompany) void printRecord('ترخيص الشركة', fieldsFor(selectedCompany));
            } },
          ]}
        />
      </View>
      <ScrollView key={`${tab}:${licenseEditId ? 'edit' : 'record'}`} contentContainerStyle={styles.content}>

        {allowed === null && <ActivityIndicator color="#246BFD" style={styles.loading} />}
        {allowed === false && (
          <View style={styles.card}>
            <Text style={styles.notice}>
              هذه الشاشة لصاحب نظام VIT فقط. صلاحيتك الحالية لا تتيحها،
              والقواعد تمنع الوصول حتى لو فُتح الرابط مباشرة.
            </Text>
          </View>
        )}
        {allowed && (
          <>
            <View style={styles.card}>
              <Text style={styles.cardTitle}>🛟 رسائل الدعم من الشركات</Text>
              {loadingData ? <Text style={styles.note}>جارٍ التحميل…</Text> : supportMessages.length === 0 && (
                <Text style={styles.note}>لا توجد رسائل دعم بعد.</Text>
              )}
              {[...new Map(supportMessages.map((m) => [m.companyId, m])).values()]
                .map((latest) => {
                  const thread = supportMessages
                    .filter((m) => m.companyId === latest.companyId)
                    .slice().reverse();
                  return (
                    <View key={latest.companyId} style={styles.supportThread}>
                      <Text style={styles.companyName}>
                        🏢 {latest.companyName || latest.companyId}
                      </Text>
                      {thread.map((entry) => (
                        <Text key={entry.id} style={styles.note}>
                          {entry.fromSupport ? '🛟 الدعم' : `👤 ${entry.authorName || 'الشركة'}`}: {entry.text}
                        </Text>
                      ))}
                      <TextInput
                        accessibilityLabel={`رد على ${latest.companyName}`}
                        value={supportReplies[latest.companyId] ?? ''}
                        onChangeText={(text) => setSupportReplies(
                          (current) => ({ ...current, [latest.companyId]: text }))}
                        placeholder="اكتب ردك للشركة..."
                        placeholderTextColor="#8A94A6"
                        multiline
                        style={styles.supportInput}
                      />
                      <Pressable accessibilityRole="button"
                        disabled={!(supportReplies[latest.companyId] ?? '').trim()}
                        onPress={() => void replySupport(latest.companyId, latest.companyName)}
                        style={styles.primary}>
                        <Text style={styles.primaryText}>إرسال الرد داخل البرنامج</Text>
                      </Pressable>
                    </View>
                  );
                })}
              {!loadingData && <PageContinuation shown={supportMessages.length} loaded={supportMessages.length} hasMore={!!inboxNext}
                busy={moreBusy || savingLicense} onMore={() => void loadMore('inbox')} />}
            </View>
            <Text style={styles.note}>
              سنة 2027 مجانية لكل الشركات. الترخيص المدفوع يبدأ بعد نهايتها.
              هنا بيانات الاشتراك فقط، بدون مبيعات أو زبائن المحلات.
            </Text>
            {dataError && <Text style={styles.success}>{dataError}</Text>}
            {message && <Text style={styles.success}>{message}</Text>}
            {pricing && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>جدول الأسعار الأولي (شهري، قابل للتعديل)</Text>
                <Text style={styles.line}>المدير/فتح الحساب: {nf.format(pricing.managerMonthly)} د.ع</Text>
                <Text style={styles.line}>عامل واحد: +{nf.format(pricing.oneWorkerMonthly)} د.ع</Text>
                <Text style={styles.line}>عاملان: +{nf.format(pricing.twoWorkersMonthly)} د.ع</Text>
                <Text style={styles.line}>خمسة عمال: +{nf.format(pricing.fiveWorkersMonthly)} د.ع</Text>
                <Text style={styles.line}>
                  ستة عمال: {pricing.sixWorkersMonthly === null
                    ? 'غير محسوم بعد' : `+${nf.format(pricing.sixWorkersMonthly)} د.ع`}
                </Text>
                <Text style={styles.note}>
                  الدفع Online مستقبلي؛ حالياً التفعيل يدوي بعد تواصل العميل مع الدعم.
                </Text>
              </View>
            )}
            <RecordTabs busy={savingLicense} listEnabled={!licenseEditId} tab={tab} count={scopedCompanies.length} detailsEnabled={!!selectedCompany}
              onList={workspace.list} onDetails={() => workspace.open()} detailsLabel="تفاصيل الترخيص" />
            {tab === 'list' && <>
              <TextInput value={search} onChangeText={value => { direct.reset(); setSearch(value); workspace.clear(); }}
                placeholder="بحث في الشركات المحمّلة" accessibilityLabel="بحث في الشركات" style={styles.input} />
              <DirectSearchPanel scopeLabel="الشركات المتاحة للمشرف" fields="بداية اسم الشركة أو المعرف المطابق" query={search}
                busy={direct.busy} disabled={loadingData || savingLicense || moreBusy} feedback={direct.feedback} onSearch={() => {
                  if (allowed) void direct.run(() => superAdminRepository().searchCompanies(search), rows => setCompanies(current => mergeRows(current, rows, row => row.id)));
                }} />
              <RecordTable disabled={savingLicense || !!licenseEditId || direct.busy} selectedId={selectedCompany?.id} onSelect={workspace.select}
                columns={[{ label: 'الشركة', flex: 1.5 }, { label: 'الانتهاء' }, { label: 'الترخيص' }]}
                rows={scopedCompanies.map(company => ({ id: company.id, label: company.name,
                  cells: [{ value: company.name, secondary: company.id }, { value: dateLabel(company.licenseEndsAt) },
                    { value: company.licenseStatus === 'active' ? 'نشط' : company.licenseStatus === 'trial' ? 'تجريبي' : company.licenseStatus,
                      tone: company.licenseStatus === 'active' ? 'good' : 'neutral' }] }))} />
              <PageContinuation shown={scopedCompanies.length} loaded={companies.length} searching={!!search.trim()} hasMore={!!companyNext}
                busy={moreBusy || savingLicense || direct.busy} onMore={() => void loadMore('companies')} />
            </>}
            {tab === 'details' && selectedCompany && <SelectedRecord title={selectedCompany.name} subtitle={selectedCompany.id}
              index={workspace.index} total={scopedCompanies.length} onMove={workspace.move} busy={savingLicense || !!licenseEditId} />}
            {(tab === 'details' && selectedCompany ? [selectedCompany] : []).map((company) => {
              const monthCount = Number(months[company.id] ?? '12');
              const workerLimit = Number(limits[company.id] ?? String(company.workerLimit || 1));
              const monthly = monthlyPrice(pricing, workerLimit);
              const total = monthly !== null
                && Number.isSafeInteger(monthCount) && monthCount > 0
                ? monthly * monthCount : null;
              return (
              <View key={company.id} style={styles.card}>
                <Text style={styles.cardTitle}>{company.name}</Text>
                <Text style={styles.line}>المالك: {company.ownerId}</Text>
                <Text style={styles.line}>
                  التسجيل: {dateLabel(company.createdAt)} · التجربة حتى {dateLabel(company.trialEndsAt)}
                </Text>
                <Text style={styles.line}>
                  الترخيص: {company.licenseStatus} · الانتهاء {dateLabel(company.licenseEndsAt)}
                </Text>
                <Text style={styles.line}>
                  العمال: {company.workerCount ?? '—'} حالياً / {nf.format(company.workerLimit)} مسموح
                </Text>
                {licenseEditId === company.id && <>
                <View style={styles.row}>
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>مدة الترخيص (أشهر)</Text>
                    <TextInput accessibilityLabel="مدة الترخيص بالأشهر"
                      value={months[company.id] ?? '12'}
                      onChangeText={(value) => setMonths((c) => ({ ...c, [company.id]: value }))}
                      keyboardType="number-pad" placeholder="أشهر" style={styles.input} />
                  </View>
                  <View style={styles.field}>
                    <Text style={styles.fieldLabel}>عدد العمال المسموح</Text>
                    <TextInput accessibilityLabel="عدد العمال المسموح"
                      value={limits[company.id] ?? String(company.workerLimit || 1)}
                      onChangeText={(value) => setLimits((c) => ({ ...c, [company.id]: value }))}
                      keyboardType="number-pad" placeholder="عمال" style={styles.input} />
                  </View>
                  <Pressable accessibilityRole="button" style={styles.primary} disabled={savingLicense || loadingData}
                    onPress={() => confirmRecordAction('تفعيل أو تمديد الترخيص',
                      `الشركة: ${company.name}، المدة: ${monthCount} شهر، العمال: ${workerLimit}.`, () => void activate(company))}>
                    <Text style={styles.primaryText}>تفعيل/تمديد</Text>
                  </Pressable>
                </View>
                <Text style={styles.priceLine}>
                  {monthly === null
                    ? 'السعر: غير محسوم لهذا العدد من العمال في جدول الأسعار الحالي.'
                    : `السعر الشهري: ${nf.format(monthly)} د.ع`
                      + (total !== null
                        ? ` · المجموع لمدة ${nf.format(monthCount)} شهر: ${nf.format(total)} د.ع`
                        : ' · أدخل مدة صحيحة بالأشهر لحساب المجموع.')}
                </Text>
                <Pressable accessibilityRole="button" disabled={savingLicense} style={styles.primary} onPress={cancelLicense}>
                  <Text style={styles.primaryText}>إلغاء التعديل</Text>
                </Pressable>
                </>}
              </View>
              );
            })}
            {!loadingData && companies.length === 0 && (
              <View style={styles.card}><Text style={styles.notice}>لا شركات ظاهرة بعد.</Text></View>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 8, paddingBottom: 40 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  back: { paddingVertical: 8, paddingRight: 8 },
  backText: { color: '#246BFD', fontWeight: '700', fontSize: 13 },
  title: { color: '#14213D', fontSize: 19, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  card: { backgroundColor: '#FFFFFF', borderRadius: 18, borderColor: '#E8ECF3', borderWidth: 1, padding: 16, marginBottom: 12 },
  supportThread: { borderTopColor: '#E8ECF3', borderTopWidth: 1, paddingTop: 12, marginTop: 12 },
  companyName: { color: '#14213D', fontSize: 14, fontWeight: '900', textAlign: 'right' },
  supportInput: {
    borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, padding: 12,
    color: '#14213D', textAlign: 'right', fontSize: 14, minHeight: 64,
    textAlignVertical: 'top', marginTop: 10, marginBottom: 10,
  },
  cardTitle: { color: '#14213D', fontSize: 14, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginBottom: 8 },
  line: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  note: { color: '#8A94A6', fontSize: 11, textAlign: 'right', writingDirection: 'rtl', lineHeight: 18, marginBottom: 12 },
  notice: { color: '#43516A', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22 },
  success: { color: '#12805C', fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginBottom: 12 },
  row: { flexDirection: 'row-reverse', gap: 10, marginTop: 12, alignItems: 'flex-end' },
  field: { alignItems: 'stretch' },
  fieldLabel: { color: '#43516A', fontSize: 11, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginBottom: 5 },
  priceLine: { color: '#12805C', fontWeight: '800', textAlign: 'right', writingDirection: 'rtl', lineHeight: 22, marginTop: 10 },
  input: { width: 90, borderWidth: 1, borderColor: '#DDE4EF', borderRadius: 12, paddingHorizontal: 10, paddingVertical: 11, color: '#14213D', textAlign: 'center', fontSize: 14 },
  primary: { flex: 1, backgroundColor: '#246BFD', borderRadius: 12, alignItems: 'center', justifyContent: 'center', padding: 13 },
  primaryText: { color: '#FFFFFF', fontWeight: '900' },
  loading: { marginTop: 30 },
});
