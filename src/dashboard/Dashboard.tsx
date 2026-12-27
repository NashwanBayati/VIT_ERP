import { isLowStock, lowStockWarningText, warehouseLowStockWarnings } from '../sales/lowStock';
import { StatusBar } from 'expo-status-bar';
import { router, useFocusEffect } from 'expo-router';
import {
  ActivityIndicator, Alert, Linking, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, View,
} from 'react-native';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { masterDataRepository, type MasterRecord } from '../masterData/repository';
import {
  expensePeriodShare, salesRepository,
  type ExpenseRecord, type RecentSale, type StockBalance,
} from '../sales/repository';
import { customerDocumentName } from '../sales/invoiceDocument';
import type { ProductRecord } from '../products/repository';
import { useCompanySession } from '../session/CompanySession';
import { ErpMaskHeader } from '../components/ErpMask';
import { FirstRunOnboarding } from '../onboarding/FirstRunOnboarding';
import { accountingDate, addBaghdadDays, calculatePeriodProfit, collectPages, debtTiming, isAccountingPeriod } from '../finance/reporting';

const whatsappNumber = process.env.EXPO_PUBLIC_WHATSAPP_NUMBER ?? '96412345678';
const whatsappMessage =
  process.env.EXPO_PUBLIC_WHATSAPP_MESSAGE ??
  'Hallo, ich möchte eine zusätzliche VIT-Lizenz für meine Firma kaufen.';
const nf = new Intl.NumberFormat('en-US');

type ExpenseRow = ExpenseRecord;

type Data = { companyId: string; requestKey: string;
  customers: MasterRecord[]; warehouses: MasterRecord[]; suppliers: MasterRecord[];
  products: ProductRecord[]; stock: StockBalance[]; sales: RecentSale[];
  expenses: ExpenseRow[]; expensesLoaded: boolean; suppliersLoaded: boolean;
};

function amount(text: string): number {
  const value = Number(text.replace(/[^\d]/g, ''));
  return Number.isSafeInteger(value) ? value : 0;
}
function Kpi({ icon, label, value, caption, color, soft, href }: {
  icon: string; label: string; value: string; caption: string; color: string; soft: string; href?: string;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={!href}
      onPress={() => href && router.push(href as never)} style={styles.kpi}>
      <View style={[styles.kpiIcon, { backgroundColor: soft }]}>
        <Text style={styles.kpiIconText}>{icon}</Text>
      </View>
      <Text style={[styles.kpiValue, { color }]}>{value}</Text>
      <Text style={styles.kpiLabel}>{label}</Text>
      <Text style={styles.kpiCaption}>{caption}</Text>
    </Pressable>
  );
}

function Quick({ icon, label, caption, href, color }: {
  icon: string; label: string; caption: string; href: string; color: string;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push(href as never)}
      style={[styles.quick, { backgroundColor: color }]}>
        <Text style={styles.quickIcon}>{icon}</Text>
        <Text style={styles.quickLabel}>{label}</Text>
        <Text style={styles.quickCaption}>{caption}</Text>
    </Pressable>
  );
}

function Module({ icon, label, count, href }: {
  icon: string; label: string; count: number | null; href: string;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={() => router.push(href as never)} style={styles.module}>
        <Text style={styles.moduleIcon}>{icon}</Text>
        <Text style={styles.moduleLabel}>{label}</Text>
        <Text style={styles.moduleCount}>{count === null ? '—' : `${nf.format(count)} سجل`}</Text>
    </Pressable>
  );
}

export function Dashboard({ email, companyId, trialEndsAt }: {
  email: string | null; companyId: string; trialEndsAt?: Date;
}) {
  const session = useCompanySession();
  const canDashboard = session.permissions.dashboard;
  const [loadedData, setData] = useState<Data | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [now, setNow] = useState(() => new Date());
  const requestKey = `${companyId}:${attempt}`;
  // Never render another company's report or a previous refresh as current.
  const data = loadedData?.requestKey === requestKey ? loadedData : null;
  const error = errorKey === requestKey;

  useEffect(() => {
    if (!canDashboard) return;
    let active = true;
    salesRepository().load(companyId, undefined, true).then((salesData) => {
      if (!active) return;
      setNow(new Date());
      setErrorKey(null);
      setData({
        companyId, requestKey,
        customers: salesData.customers,
        warehouses: salesData.warehouses,
        suppliers: [],
        products: salesData.products,
        stock: salesData.stock,
        sales: salesData.sales,
        expenses: [],
        expensesLoaded: false,
        suppliersLoaded: false,
      });
      salesRepository().loadExpenses(companyId, true)
        .then((expenses) => {
          if (!active) return;
          setData((previous) => previous?.requestKey === requestKey ? { ...previous, expenses, expensesLoaded: true } : previous);
        })
        .catch(() => undefined);
      collectPages((after) => masterDataRepository().list(companyId, 'suppliers', after,
        { requireLive: true, includeEditorNames: false }))
        .then((suppliers) => {
          if (!active) return;
          setData((previous) => previous?.requestKey === requestKey
            ? { ...previous, suppliers: suppliers.filter((r) => !r.incomplete), suppliersLoaded: true }
            : previous);
        })
        .catch(() => undefined);
    }).catch(() => { if (active) setErrorKey(requestKey); });
    return () => { active = false; };
  }, [companyId, requestKey, canDashboard]);

  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) {
      firstFocus.current = false;
      return;
    }
    setAttempt((value) => value + 1);
  }, []));

  const stats = useMemo(() => {
    const sales = (data?.sales ?? []).filter((s) => s.status === 'posted');
    const today = sales.filter((sale) => isAccountingPeriod(accountingDate(sale), now, 'day'));
    const byId = new Map((data?.products ?? []).map((p) => [p.id, p]));
    const stockByProduct = new Map<string, number>();
    let inventoryValue = 0;
    let inventoryCostComplete = true;
    for (const item of data?.stock ?? []) {
      const product = byId.get(item.productId);
      if (!product) {
        if (item.quantity !== 0) inventoryCostComplete = false;
        continue;
      }
      if (product.input.itemType === 'service') continue;
      stockByProduct.set(item.productId, (stockByProduct.get(item.productId) ?? 0) + item.quantity);
      if (item.quantity !== 0 && !product.input.purchasePrice.trim()) inventoryCostComplete = false;
      inventoryValue += item.quantity * amount(product.input.purchasePrice ?? '');
    }
    const lowStock = (data?.products ?? []).filter((p) => {
      if (p.input.itemType === 'service' || p.input.status !== 'active') return false;
      const minimum = amount(p.input.minimumStock);
      const quantity = stockByProduct.get(p.id) ?? 0;
      return isLowStock(quantity, minimum);
    });
    const warehouseWarnings = warehouseLowStockWarnings(data?.stock ?? [], data?.products ?? [],
      new Set((data?.warehouses ?? []).filter(w => w.values.status === 'active').map(w => w.id)));
    const days = Array.from({ length: 7 }, (_, i) => {
      const day = addBaghdadDays(now, i - 6);
      return {
        label: i === 6 ? 'اليوم' : day.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', weekday: 'short', day: 'numeric' }),
        total: sales.filter((sale) => isAccountingPeriod(accountingDate(sale), day, 'day'))
          .reduce((sum, s) => sum + s.total, 0),
      };
    });
    const periodSummary = (period: 'month' | 'year') => {
      const expenses = data?.expensesLoaded ? data.expenses
        .reduce((sum, expense) => sum + expensePeriodShare(expense, period, now), 0) : null;
      return calculatePeriodProfit(sales, expenses, now, period);
    };
    const openDebts = sales.filter((sale) => sale.remainingAmount > 0);
    const overdue = openDebts.filter((sale) => debtTiming(sale.dueDate, now) === 'overdue');
    const dueSoon = openDebts.filter((sale) => debtTiming(sale.dueDate, now) === 'soon');
    return {
      debtAlert: {
        overdueTotal: overdue.reduce((sum, sale) => sum + sale.remainingAmount, 0),
        overdueCount: overdue.length,
        dueSoonTotal: dueSoon.reduce((sum, sale) => sum + sale.remainingAmount, 0),
        dueSoonCount: dueSoon.length,
      },
      month: periodSummary('month'),
      year: periodSummary('year'),
      todayTotal: today.reduce((sum, s) => sum + s.total, 0),
      todayPaid: today.reduce((sum, s) => sum + s.paidAmount, 0),
      todayCredit: today.reduce((sum, s) => sum + s.remainingAmount, 0),
      todayCount: today.length,
      receivables: sales.reduce((sum, s) => sum + s.remainingAmount, 0),
      inventoryValue: inventoryCostComplete ? inventoryValue : null, lowStock, warehouseWarnings, days,
      topProducts: (() => {
        const totals = new Map<string, number>();
        for (const sale of sales) {
          const subtotal = sale.items.reduce((sum, item) => sum + item.total, 0);
          const factor = subtotal > 0 ? sale.total / subtotal : 1;
          for (const item of sale.items) {
            totals.set(item.productName,
              (totals.get(item.productName) ?? 0) + Math.round(item.total * factor));
          }
        }
        return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
      })(),
      topDebtors: (() => {
        const totals = new Map<string, { name: string; total: number }>();
        for (const sale of sales) if (sale.remainingAmount > 0) {
          const key = sale.customerId ? `customer:${sale.customerId}` : `invoice:${sale.id}`;
          const name = sale.customerId ? customerDocumentName(sale) : `${customerDocumentName(sale)} (${sale.invoiceNumber})`;
          totals.set(key, { name, total: (totals.get(key)?.total ?? 0) + sale.remainingAmount });
        }
        return [...totals.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, 3);
      })(),
      maxDay: Math.max(1, ...days.map((d) => d.total)),
    };
  }, [data, now]);

  const openWhatsApp = async () => {
    try {
      await Linking.openURL(`https://wa.me/${whatsappNumber}?text=${encodeURIComponent(whatsappMessage)}`);
    } catch {
      Alert.alert('WhatsApp', 'تعذر فتح واتساب. حاول مرة أخرى.');
    }
  };

  useEffect(() => {
    if (canDashboard) return;
    const p = session.permissions;
    const target = p.sales ? '/sales' : p.products ? '/master-data/products'
      : p.customers ? '/master-data/customers' : p.inventory ? '/master-data/warehouses'
      : p.suppliers ? '/master-data/suppliers' : p.expenses ? '/expenses' : '/support';
    router.replace(target as never);
  }, [canDashboard, session.permissions]);
  if (!canDashboard) {
    return (
      <SafeAreaView style={styles.safe}>
        <View style={styles.loading}>
          <ActivityIndicator color="#246BFD" size="large" />
          <Text style={styles.muted}>جارٍ فتح القسم المسموح لك…</Text>
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="dark" />
      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View>
            <Text style={styles.logo}>VIT</Text>
            <Text style={styles.brandCaption}>نظام إدارة الأعمال ERP</Text>
          </View>
          <View style={styles.headerText}>
            <Text style={styles.greeting}>مرحباً بك</Text>
            {email && <Text style={styles.email}>{email}</Text>}
            <Text style={styles.date}>
              {now.toLocaleDateString('ar-IQ-u-nu-latn', {
                timeZone: 'Asia/Baghdad', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
              })}
            </Text>
          </View>
        </View>

        <ErpMaskHeader
          title="🏠 الصفحة الرئيسية"
          actions={[
            { key: 'new', label: 'جديد (فاتورة)', onPress: () => router.push('/sales?view=new') },
            { key: 'search', label: 'بحث (تحديث)', onPress: () => setAttempt((v) => v + 1) },
            { key: 'print', onPress: () => { if (typeof window !== 'undefined') window.print?.(); } },
          ]}
        />

        <FirstRunOnboarding key={JSON.stringify([session.companyId, session.user.uid, session.role])}
          session={session} data={data} dataError={error} onRefresh={() => setAttempt(v => v + 1)} />

        {!data && !error && (
          <View style={styles.loading}>
            <ActivityIndicator color="#246BFD" size="large" />
            <Text style={styles.muted}>جارٍ تحميل لوحة المعلومات...</Text>
          </View>
        )}
        {error && (
          <View style={styles.loading}>
            <Text style={styles.error}>تعذر تحميل بيانات لوحة المعلومات.</Text>
            <Pressable accessibilityRole="button" style={styles.retry}
              onPress={() => setAttempt((v) => v + 1)}>
              <Text style={styles.retryText}>إعادة المحاولة</Text>
            </Pressable>
          </View>
        )}

        <View style={styles.hero}>
          <View style={styles.heroTop}>
            <Text style={styles.heroIcon}>💸</Text>
            <View style={styles.heroText}>
              <Text style={styles.heroLabel}>مبيعات اليوم</Text>
              <Text style={styles.heroValue}>{data ? `${nf.format(stats.todayTotal)} د.ع` : '—'}</Text>
            </View>
          </View>
          <View style={styles.heroStats}>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatValue}>{data ? nf.format(stats.todayCount) : '—'}</Text>
              <Text style={styles.heroStatLabel}>فاتورة اليوم</Text>
            </View>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatValue}>{data ? `${nf.format(stats.todayPaid)} د.ع` : '—'}</Text>
              <Text style={styles.heroStatLabel}>واصل الفواتير</Text>
            </View>
            <View style={styles.heroStat}>
              <Text style={styles.heroStatValue}>{data ? `${nf.format(stats.todayCredit)} د.ع` : '—'}</Text>
              <Text style={styles.heroStatLabel}>المتبقي</Text>
            </View>
          </View>
        </View>

        {data && (stats.debtAlert.overdueCount > 0 || stats.debtAlert.dueSoonCount > 0) && (
          <Pressable accessibilityRole="button" style={styles.debtAlert}
            onPress={() => router.push('/debts' as never)}>
            <Text style={styles.debtAlertTitle}>تنبيه ديون الزبائن</Text>
            {stats.debtAlert.overdueCount > 0 && (
              <Text style={styles.debtAlertOverdue}>
                متأخر: {nf.format(stats.debtAlert.overdueTotal)} د.ع
                ({nf.format(stats.debtAlert.overdueCount)} فاتورة)
              </Text>
            )}
            {stats.debtAlert.dueSoonCount > 0 && (
              <Text style={styles.debtAlertSoon}>
                يستحق خلال 3 أيام: {nf.format(stats.debtAlert.dueSoonTotal)} د.ع
                ({nf.format(stats.debtAlert.dueSoonCount)} فاتورة)
              </Text>
            )}
            <Text style={styles.debtAlertLink}>افتح قائمة الديون ‹</Text>
          </Pressable>
        )}

        <Text style={styles.section}>ملخص الشهر والسنة</Text>
        <View style={styles.grid}>
          {([
            { title: 'الشهر الحالي', summary: stats.month },
            { title: 'السنة الحالية', summary: stats.year },
          ]).map(({ title, summary }) => (
            <View key={title} style={styles.periodCard}>
              <Text style={styles.periodTitle}>{title}</Text>
              <View style={styles.periodRow}>
                <Text style={styles.periodLabel}>الواردات (المبيعات)</Text>
                <Text style={styles.periodIncome}>{data ? `${nf.format(summary.income)} د.ع` : '—'}</Text>
              </View>
              <View style={styles.periodRow}>
                <Text style={styles.periodLabel}>تكلفة المبيعات</Text>
                <Text style={styles.periodExpense}>{data && summary.costs !== null ? `${nf.format(summary.costs)} د.ع` : '—'}</Text>
              </View>
              <View style={styles.periodRow}>
                <Text style={styles.periodLabel}>مجمل الربح التقديري</Text>
                <Text style={summary.gross !== null && summary.gross < 0 ? styles.periodExpense : styles.periodIncome}>
                  {data && summary.gross !== null ? `${nf.format(summary.gross)} د.ع` : '—'}
                </Text>
              </View>
              <View style={styles.periodRow}>
                <Text style={styles.periodLabel}>المصروفات</Text>
                <Text style={styles.periodExpense}>{summary.expenses !== null ? `${nf.format(summary.expenses)} د.ع` : '—'}</Text>
              </View>
              <View style={[styles.periodRow, styles.periodNetRow]}>
                <Text style={styles.periodLabel}>صافي الربح التقديري</Text>
                <Text style={summary.net !== null && summary.net < 0 ? styles.periodExpense : styles.periodIncome}>
                  {data && summary.net !== null ? `${nf.format(summary.net)} د.ع` : '—'}
                </Text>
              </View>
              {data && summary.missingCostInvoices > 0 && <Text style={styles.periodNote}>
                الربح غير متاح: {nf.format(summary.missingCostInvoices)} فاتورة دون تكلفة تاريخية كاملة.
              </Text>}
            </View>
          ))}
        </View>
        <Text style={styles.periodNote}>
          الملخص حسب تاريخ الفاتورة بتوقيت العراق ومن جميع السجلات المحمّلة. الربح التقديري مبني على سعر الشراء المسجل عند ترحيل الفاتورة والمصروفات. المصروفات الدورية محسوبة بحصة الفترة.
        </Text>

        <Text style={styles.section}>إجراءات سريعة</Text>
        <View style={styles.grid}>
          <Quick icon="▤" label="فاتورة بيع" caption="بيع وخصم مخزون" href="/sales?view=new" color="#246BFD" />
          <Quick icon="▦" label="إضافة منتج" caption="منتج وسعر وباركود" href="/master-data/products" color="#16A878" />
          <Quick icon="◎" label="إضافة عميل" caption="عميل ورقم هاتف" href="/master-data/customers" color="#7C5CFC" />
          <Quick icon="▥" label="إدخال مخزون" caption="كمية جديدة للمخزن" href="/sales?view=stock" color="#EF9847" />
        </View>

        <Text style={styles.section}>مؤشرات العمل</Text>
        <View style={styles.grid}>
          <Kpi href="/master-data/products" icon="▦" label="قيمة المخزون" color="#246BFD" soft="#E8F0FF"
            value={data && stats.inventoryValue !== null ? `${nf.format(stats.inventoryValue)} د.ع` : '—'} caption={data && stats.inventoryValue === null ? 'أسعار شراء غير مكتملة' : 'حسب سعر الشراء الحالي'} />
          <Kpi href="/master-data/customers" icon="◉" label="ديون العملاء" color="#C0394B" soft="#FDECEA"
            value={data ? `${nf.format(stats.receivables)} د.ع` : '—'} caption="متبقي من الفواتير" />
          <Kpi href="/master-data/products" icon="!" label="تنبيه مخزون" color="#A85B16" soft="#FFF1E3"
            value={data ? nf.format(stats.lowStock.length) : '—'}
            caption={!data ? 'جارٍ التحميل…'
              : stats.lowStock.length
                ? stats.lowStock.slice(0, 2).map((p) => p.input.name).join('، ')
                : 'لا توجد منتجات منخفضة'} />
          <Kpi href="/master-data/customers" icon="◎" label="العملاء" color="#16A878" soft="#E4F8F1"
            value={data ? nf.format(data.customers.length) : '—'}
            caption={data ? 'عميل مسجل — اضغط للعرض' : 'جارٍ التحميل…'} />
        </View>

        {data && stats.warehouseWarnings.length > 0 && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>⚠️ تنبيهات المخزون حسب المخزن ({nf.format(stats.warehouseWarnings.length)})</Text>
            {stats.warehouseWarnings.slice(0, 5).map(alert => <Text key={alert.warehouseId + ':' + alert.productId} style={styles.kpiCaption}>
              {lowStockWarningText(alert, data.warehouses.find(w => w.id === alert.warehouseId)?.values.name ?? '')}
            </Text>)}
            <Pressable accessibilityRole="button" onPress={() => router.push('/sales?view=stock')}>
              <Text style={styles.kpiCaption}>عرض أرصدة المخزون ({nf.format(stats.warehouseWarnings.length)} تنبيه) ←</Text>
            </Pressable>
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.cardTitle}>مبيعات آخر 7 أيام</Text>
          <View style={styles.chart}>
            {stats.days.map((day, i) => (
              <View key={i} style={styles.chartCol}>
                <Text style={styles.chartValue}>{day.total ? nf.format(day.total) : ''}</Text>
                <View style={styles.chartTrack}>
                  <View style={[styles.chartBar, {
                    height: `${data && day.total ? Math.max(4, (day.total / stats.maxDay) * 100) : 0}%`,
                  }]} />
                </View>
                <Text style={styles.chartLabel}>{day.label}</Text>
              </View>
            ))}
          </View>
          {!data
            ? <Text style={styles.empty}>جارٍ تحميل المبيعات…</Text>
            : stats.days.every((d) => d.total === 0) && (
              <Text style={styles.empty}>
                لا توجد مبيعات بعد. أنشئ أول فاتورة من زر «فاتورة بيع» وستظهر هنا مباشرة.
              </Text>
            )}
        </View>

        <Text style={styles.section}>أقسام النظام</Text>
        <View style={styles.grid}>
          <Module icon="▤" label="المبيعات والمخزون" count={data ? data.sales.length : null} href="/sales" />
          <Module icon="▦" label="المنتجات" count={data ? data.products.length : null} href="/master-data/products" />
          <Module icon="◎" label="العملاء" count={data ? data.customers.length : null} href="/master-data/customers" />
          <Module icon="⇄" label="الموردون" count={data?.suppliersLoaded ? data.suppliers.length : null} href="/master-data/suppliers" />
          <Module icon="▥" label="المخازن" count={data ? data.warehouses.length : null} href="/master-data/warehouses" />
          <Module icon="◈" label="المصروفات" count={data?.expensesLoaded ? data.expenses.length : null} href="/expenses" />
          <Pressable accessibilityRole="button" onPress={() => void openWhatsApp()} style={styles.module}>
            <Text style={styles.moduleIcon}>💬</Text>
            <Text style={styles.moduleLabel}>شراء ترخيص</Text>
            <Text style={styles.moduleCount}>تواصل واتساب</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>أفضل المنتجات وأكبر الديون</Text>
          {!data
            ? <Text style={styles.empty}>جارٍ التحميل…</Text>
            : stats.topProducts.length === 0 && stats.topDebtors.length === 0
            ? <Text style={styles.empty}>ستظهر هنا بعد أول فواتير وديون.</Text>
            : (
              <>
                {stats.topProducts.map(([name, total]) => (
                  <View key={name} style={styles.invoiceRow}>
                    <Text style={styles.invoiceTitle}>▦ {name}</Text>
                    <Text style={styles.invoiceTotal}>{nf.format(total)} د.ع</Text>
                  </View>
                ))}
                {stats.topDebtors.map(([id, { name, total }]) => (
                  <View key={id} style={styles.invoiceRow}>
                    <Text style={styles.invoiceTitle}>◉ {name}</Text>
                    <Text style={styles.debt}>دين {nf.format(total)} د.ع</Text>
                  </View>
                ))}
              </>
            )}
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>آخر الفواتير</Text>
          {!data
            ? <Text style={styles.empty}>جارٍ تحميل الفواتير…</Text>
            : data.sales.length === 0
            ? <Text style={styles.empty}>لا توجد فواتير بعد.</Text>
            : data.sales.slice(0, 5).map((sale) => (
              <View key={sale.id} style={styles.invoiceRow}>
                <View style={styles.invoiceInfo}>
                  <Text style={styles.invoiceTitle}>{sale.invoiceNumber} — {customerDocumentName(sale)}</Text>
                  <Text style={styles.invoiceMeta}>
                    {sale.warehouseName}
                    {accountingDate(sale)
                      ? ` · ${accountingDate(sale)!.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', dateStyle: 'medium' })}`
                      : ''}
                  </Text>
                </View>
                <View>
                  <Text style={styles.invoiceTotal}>{nf.format(sale.total)} د.ع</Text>
                  <Text style={sale.remainingAmount > 0 ? styles.debt : styles.paid}>
                    {sale.remainingAmount > 0 ? `متبقي ${nf.format(sale.remainingAmount)}` : 'مدفوعة ✓'}
                  </Text>
                </View>
              </View>
            ))}
        </View>

        <View style={styles.subscription}>
          <Text style={styles.subIcon}>🧾</Text>
          <View style={styles.subText}>
            <Text style={styles.subTitle}>الاشتراك</Text>
            <Text style={styles.subCaption}>
              {(() => {
                const freeUntil = new Date('2027-12-31T23:59:59+03:00');
                const effective = trialEndsAt && trialEndsAt > freeUntil ? trialEndsAt : freeUntil;
                const days = Math.ceil((effective.getTime() - now.getTime()) / 86400000);
                return days > 0
                  ? `مجاني حتى نهاية 2027 (${effective.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' })}) — متبقي ${nf.format(days)} يوم`
                  : 'انتهت الفترة المجانية. بياناتك محفوظة ولا تُحذف؛ تواصل لشراء ترخيص للاستمرار.';
              })()}
            </Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 1080, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 20, paddingBottom: 28 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 },
  logo: { color: '#246BFD', fontSize: 29, fontWeight: '900', letterSpacing: 1 },
  brandCaption: { color: '#718096', fontSize: 11, fontWeight: '700' },
  headerText: { flex: 1, marginLeft: 16 },
  greeting: { color: '#14213D', fontSize: 19, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  email: { color: '#43516A', fontSize: 12, marginTop: 3, textAlign: 'right' },
  date: { color: '#718096', fontSize: 11, marginTop: 3, textAlign: 'right', writingDirection: 'rtl' },
  loading: { backgroundColor: '#fff', borderRadius: 18, padding: 22, alignItems: 'center', marginBottom: 16 },
  muted: { color: '#718096', marginTop: 10 },
  error: { color: '#B3261E', fontWeight: '700', textAlign: 'center' },
  retry: { backgroundColor: '#EEF4FF', borderRadius: 10, paddingHorizontal: 18, paddingVertical: 10, marginTop: 12 },
  retryText: { color: '#246BFD', fontWeight: '800' },
  hero: { backgroundColor: '#1D5FE0', borderRadius: 24, padding: 22, elevation: 6 },
  heroTop: { flexDirection: 'row-reverse', alignItems: 'center', gap: 14 },
  heroIcon: { fontSize: 26, backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 16, padding: 10, overflow: 'hidden' },
  heroText: { flex: 1 },
  heroLabel: { color: '#D9E5FF', fontSize: 13, textAlign: 'right', writingDirection: 'rtl' },
  heroValue: { color: '#fff', fontSize: 30, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 2 },
  heroStats: { flexDirection: 'row-reverse', gap: 10, marginTop: 18 },
  heroStat: { flex: 1, backgroundColor: 'rgba(255,255,255,0.14)', borderRadius: 14, padding: 12, alignItems: 'center' },
  heroStatValue: { color: '#fff', fontSize: 13, fontWeight: '800', textAlign: 'center' },
  heroStatLabel: { color: '#D9E5FF', fontSize: 10, marginTop: 3 },
  debtAlert: { backgroundColor: '#FFF4E0', borderColor: '#E8A33D', borderWidth: 1, borderRadius: 18, padding: 16, marginTop: 16 },
  debtAlertTitle: { color: '#14213D', fontSize: 14, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  debtAlertOverdue: { color: '#B3261E', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 7 },
  debtAlertSoon: { color: '#A85B16', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 5 },
  debtAlertLink: { color: '#246BFD', fontWeight: '800', textAlign: 'right', writingDirection: 'rtl', marginTop: 9 },
  periodCard: { flexGrow: 1, flexBasis: '46%', minWidth: 160, backgroundColor: '#fff', borderRadius: 20, padding: 16, borderColor: '#E8ECF3', borderWidth: 1 },
  periodTitle: { color: '#14213D', fontSize: 14, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginBottom: 8 },
  periodRow: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6 },
  periodNetRow: { borderTopColor: '#E8ECF3', borderTopWidth: 1, marginTop: 4, paddingTop: 10 },
  periodLabel: { color: '#4A5568', fontSize: 12, fontWeight: '700', textAlign: 'right' },
  periodIncome: { color: '#12805C', fontSize: 13, fontWeight: '900' },
  periodExpense: { color: '#C0394B', fontSize: 13, fontWeight: '900' },
  periodNote: { color: '#8A94A6', fontSize: 10, textAlign: 'right', writingDirection: 'rtl', marginTop: 8, lineHeight: 17 },
  section: { color: '#14213D', fontSize: 17, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl', marginTop: 24, marginBottom: 12 },
  grid: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 12 },
  quick: { flexGrow: 1, flexBasis: '46%', minWidth: 150, borderRadius: 20, padding: 18, alignItems: 'flex-end' },
  quickIcon: { fontSize: 19 },
  quickLabel: { color: '#fff', fontSize: 16, fontWeight: '900', marginTop: 10, textAlign: 'right' },
  quickCaption: { color: 'rgba(255,255,255,0.85)', fontSize: 11, marginTop: 3, textAlign: 'right' },
  kpi: { flexGrow: 1, flexBasis: '46%', minWidth: 150, backgroundColor: '#fff', borderRadius: 20, padding: 16, borderColor: '#E8ECF3', borderWidth: 1, alignItems: 'flex-end' },
  kpiIcon: { borderRadius: 13, padding: 9 },
  kpiIconText: { fontSize: 19 },
  kpiValue: { fontSize: 19, fontWeight: '900', marginTop: 12, textAlign: 'right' },
  kpiLabel: { color: '#14213D', fontSize: 13, fontWeight: '800', marginTop: 3, textAlign: 'right' },
  kpiCaption: { color: '#718096', fontSize: 10, marginTop: 3, textAlign: 'right', lineHeight: 16 },
  card: { backgroundColor: '#fff', borderRadius: 18, padding: 14, marginTop: 16, borderColor: '#E8ECF3', borderWidth: 1 },
  cardTitle: { color: '#14213D', fontSize: 16, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  chart: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, height: 190, marginTop: 18 },
  chartCol: { flex: 1, alignItems: 'center', height: '100%' },
  chartValue: { color: '#43516A', fontSize: 10, fontWeight: '700', height: 16 },
  chartTrack: { flex: 1, width: '72%', maxWidth: 54, backgroundColor: '#EEF2F8', borderRadius: 10, justifyContent: 'flex-end', overflow: 'hidden' },
  chartBar: { width: '100%', backgroundColor: '#246BFD', borderRadius: 10 },
  chartLabel: { color: '#718096', fontSize: 10, fontWeight: '700', marginTop: 7 },
  empty: { color: '#718096', textAlign: 'right', marginTop: 12, lineHeight: 21 },
  module: { flexGrow: 1, flexBasis: '30%', minWidth: 104, backgroundColor: '#fff', borderRadius: 18, padding: 16, borderColor: '#E8ECF3', borderWidth: 1, alignItems: 'center' },
  moduleIcon: { fontSize: 24 },
  moduleLabel: { color: '#14213D', fontSize: 13, fontWeight: '800', marginTop: 9, textAlign: 'center' },
  moduleCount: { color: '#718096', fontSize: 10, marginTop: 4 },
  invoiceRow: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', gap: 12, borderTopColor: '#E8ECF3', borderTopWidth: 1, paddingVertical: 13 },
  invoiceInfo: { flex: 1 },
  invoiceTitle: { color: '#14213D', fontSize: 13, fontWeight: '800', textAlign: 'right' },
  invoiceMeta: { color: '#718096', fontSize: 10, marginTop: 4, textAlign: 'right' },
  invoiceTotal: { color: '#14213D', fontSize: 13, fontWeight: '900', textAlign: 'left' },
  debt: { color: '#C0394B', fontSize: 10, fontWeight: '700', marginTop: 3, textAlign: 'left' },
  paid: { color: '#16A878', fontSize: 10, fontWeight: '700', marginTop: 3, textAlign: 'left' },
  subscription: { flexDirection: 'row-reverse', alignItems: 'center', gap: 12, backgroundColor: '#E8F8F1', borderRadius: 18, padding: 16, marginTop: 16 },
  subIcon: { fontSize: 22 },
  subText: { flex: 1 },
  subTitle: { color: '#14213D', fontSize: 13, fontWeight: '900', textAlign: 'right' },
  subCaption: { color: '#43516A', fontSize: 11, marginTop: 3, textAlign: 'right' },
});
