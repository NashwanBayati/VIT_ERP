import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Image, Modal, Platform, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { useCompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import type { Permissions } from '../company/permissions';
import {
  canManageStock, canSell, salesRepository, SalesValidationError,
  type PaymentMethod, type PendingSale, type RecentSale, type SalesRole, type SavedInvoice, type StockBalance, type SalesBrowseCursors, type SalesBrowseResource,
} from './repository';
import { masterDataRepository, type MasterRecord } from '../masterData/repository';
import { productRepository, type ProductRecord } from '../products/repository';
import { loadProductImage } from '../products/productImages';
import { matchesSearch } from '../searchText';
import { ContactPickerButton } from '../contacts/ContactPickerButton';
import { cleanPhone, isPhoneOnlyName, matchesPhoneQuery, normalizeDigits, resolveExactCustomer, validContactPhone, fillContactForm } from '../contacts/contactModel';
import { ErpMaskHeader } from '../components/ErpMask';
import { DetailFields, RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { invoiceCommands } from '../components/recordWorkspaceModel';
import { printRecord } from '../components/recordPrint';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { useWorkspaceDraftGuard, requestWorkspaceNavigation } from '../components/useWorkspaceDraftGuard';
import { displayCustomerName, mergeRows, paymentValidation, type CustomerMode } from './salesUxModel';
import { addBaghdadDays, baghdadDateKey, debtTiming, parseBaghdadDate } from '../finance/reporting';

const numberFormat = new Intl.NumberFormat('en-US');

export function paymentMethodLabel(method?: PaymentMethod): string {
  return method === 'transfer' ? 'تحويل' : method === 'debt' ? 'لم تُستلم دفعة' : 'نقداً';
}

function parseAmount(text: string): number {
  const normalized = text.replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  }).replace(/[,\s]/g, '');
  if (!normalized) return 0;
  if (!/^\d+$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

function todayText(offsetDays = 0): string {
  return baghdadDateKey(addBaghdadDays(new Date(), offsetDays));
}

const parseInvoiceDate = parseBaghdadDate;

function Chip({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={[styles.chip, active && styles.chipActive]}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ActionButton({
  label, onPress, disabled = false, secondary = false,
}: {
  label: string; onPress: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[secondary ? styles.secondaryButton : styles.primaryButton, disabled && styles.disabled]}
    >
      <Text style={secondary ? styles.secondaryText : styles.primaryText}>{label}</Text>
    </Pressable>
  );
}


type Branding = { name: string; logoUrl: string };

function ProductThumb({ companyId, product }: { companyId: string; product: ProductRecord }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    if (!product.imageId) return;
    let active = true;
    let loaded: { uri: string; dispose: () => void } | undefined;
    loadProductImage(companyId, product.id, product.imageId)
      .then((result) => {
        if (active) { loaded = result; setUri(result.uri); } else result.dispose();
      })
      .catch(() => undefined);
    return () => { active = false; loaded?.dispose(); };
  }, [companyId, product.id, product.imageId]);
  if (!uri) return null;
  return <Image source={{ uri }} style={styles.productThumb}
    accessibilityLabel={`صورة ${product.input.name}`} />;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char] ?? char));
}

function invoiceHtml(invoice: SavedInvoice, paper: 'a4' | '58' | '80' = 'a4', branding?: Branding): string {
  const rows = invoice.items.map((item, index) => `
    <tr>
      <td>${index + 1}</td>
      <td>${escapeHtml(item.productName)}</td>
      <td>${numberFormat.format(item.quantity)} ${escapeHtml(item.unit)}</td>
      <td>${numberFormat.format(item.unitPrice)}</td>
      <td>${numberFormat.format(item.total)}</td>
    </tr>`).join('');
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<title>فاتورة ${escapeHtml(invoice.invoiceNumber)}</title>
<style>
  body{font-family:Arial,sans-serif;color:#14213D;margin:${paper === 'a4' ? '24px' : '4mm'};${paper === 'a4' ? '' : `width:${paper}mm;font-size:12px`}}
  h1{text-align:center;color:#246BFD;margin:0}
  h2{text-align:center;margin:6px 0 18px}
  table{width:100%;border-collapse:collapse;margin:16px 0}
  th,td{border:1px solid #D8E0EB;padding:8px;text-align:right}
  th{background:#EEF4FF}
  .meta,.totals{line-height:1.9}
  .totals{font-weight:bold}
  @media print{body{margin:8mm}}
</style></head><body>
${branding?.logoUrl?.startsWith('https://') ? `<div style="text-align:center"><img src="${escapeHtml(branding.logoUrl)}" style="max-height:72px;max-width:180px"></div>` : ''}
<h1>${escapeHtml(branding?.name?.trim() || 'VIT')}</h1><h2>فاتورة بيع ${escapeHtml(invoice.invoiceNumber)}</h2>
<div class="meta">
  الحالة: ${invoice.status === 'returned' ? 'مرتجعة' : invoice.status === 'cancelled' ? 'ملغاة' : invoice.status === 'draft' ? 'مسودة' : 'مرحّلة'}<br>
  العميل: ${escapeHtml(displayCustomerName(invoice))}<br>
  ${invoice.warehouseName ? `المخزن: ${escapeHtml(invoice.warehouseName)}<br>` : ''}
  ${(invoice.invoiceDate ?? invoice.createdAt) ? `التاريخ: ${escapeHtml((invoice.invoiceDate ?? invoice.createdAt)!.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', dateStyle: 'medium' }))}` : ''}
</div>
<table><thead><tr><th>#</th><th>المنتج</th><th>الكمية</th><th>السعر</th><th>المجموع</th></tr></thead>
<tbody>${rows}</tbody></table>
<div class="totals">
  المجموع قبل الخصم: ${numberFormat.format(invoice.subtotal)} د.ع<br>
  ${invoice.discount > 0 ? `الخصم: ${numberFormat.format(invoice.discount)} د.ع<br>` : ''}
  إجمالي الفاتورة: ${numberFormat.format(invoice.total)} د.ع<br>
  المدفوع: ${numberFormat.format(invoice.paidAmount)} د.ع<br>
  المتبقي: ${numberFormat.format(invoice.remainingAmount)} د.ع<br>
  طريقة الدفع: ${paymentMethodLabel(invoice.paymentMethod)}
  ${invoice.remainingAmount > 0 && invoice.dueDate ? `<br>تاريخ استحقاق المتبقي: ${escapeHtml(invoice.dueDate.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' }))}` : ''}
  ${invoice.note ? `<br>ملاحظة: ${escapeHtml(invoice.note)}` : ''}
</div>
<p style="text-align:center">شكراً لتعاملكم معنا</p>
</body></html>`;
}

async function printInvoice(invoice: SavedInvoice, paper: 'a4' | '58' | '80' = 'a4', branding?: Branding): Promise<void> {
  if (Platform.OS !== 'web') {
    // Android print service / iOS AirPrint, using the printer connected to the device.
    await Print.printAsync({ html: invoiceHtml(invoice, paper, branding) });
    return;
  }
  const printWindow = globalThis.open('', '_blank');
  if (!printWindow) {
    Alert.alert('الطباعة', 'تعذر فتح نافذة الطباعة. اسمح بالنوافذ المنبثقة وحاول مجدداً.');
    return;
  }
  printWindow.document.open();
  printWindow.document.write(invoiceHtml(invoice, paper, branding).replace(
    '</body>',
    '<script>window.onload=function(){window.focus();window.print();};</script></body>',
  ));
  printWindow.document.close();
}

async function shareInvoicePdf(invoice: SavedInvoice, branding?: Branding): Promise<void> {
  const { uri } = await Print.printToFileAsync({ html: invoiceHtml(invoice, 'a4', branding) });
  if (!(await Sharing.isAvailableAsync())) {
    Alert.alert('مشاركة PDF', 'المشاركة غير متاحة على هذا الجهاز.');
    return;
  }
  await Sharing.shareAsync(uri, {
    mimeType: 'application/pdf',
    UTI: '.pdf',
    dialogTitle: `فاتورة ${invoice.invoiceNumber}`,
  });
}

function InvoiceActions({ invoice, branding }: { invoice: SavedInvoice; branding?: Branding }) {
  const run = (action: () => Promise<void>, failure: string) => {
    action().catch(() => Alert.alert('الفاتورة', failure));
  };
  return (
    <View style={styles.invoiceActions}>
      <Pressable
        accessibilityRole="button"
        onPress={() => run(() => printInvoice(invoice, 'a4', branding), 'تعذر تجهيز الفاتورة للطباعة.')}
        style={styles.invoiceAction}
      >
        <Text style={styles.invoiceActionText}>🖨️ طباعة A4</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => run(() => printInvoice(invoice, '80', branding), 'تعذر تجهيز وصل الطباعة.')}
        style={[styles.invoiceAction, styles.thermalAction]}
      >
        <Text style={styles.invoiceActionText}>🧾 وصل 80مم</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => run(() => printInvoice(invoice, '58', branding), 'تعذر تجهيز وصل الطباعة.')}
        style={[styles.invoiceAction, styles.thermalAction]}
      >
        <Text style={styles.invoiceActionText}>🧾 وصل 58مم</Text>
      </Pressable>
      {Platform.OS !== 'web' && (
        <Pressable
          accessibilityRole="button"
          onPress={() => run(() => shareInvoicePdf(invoice, branding), 'تعذر تجهيز ملف PDF للفاتورة.')}
          style={[styles.invoiceAction, styles.pdfAction]}
        >
          <Text style={styles.invoiceActionText}>📄 مشاركة PDF</Text>
        </Pressable>
      )}
    </View>
  );
}

export function SalesScreen() {
  const { companyId, user } = useCompanySession();
  return <CompanySalesScreen key={JSON.stringify([companyId, user.uid])} />;
}

function CompanySalesScreen() {
  const { companyId, user, displayName } = useCompanySession();
  const { view: viewParam } = useLocalSearchParams<{ view?: string }>();
  const view = viewParam === 'new' || viewParam === 'invoices' || viewParam === 'stock'
    ? viewParam : viewParam === 'hub' ? 'hub' : 'invoices';
  const [loadResult, setLoadResult] = useState<{ key: string; state: 'ready' | 'error' } | null>(null);
  const [reportNow, setReportNow] = useState(() => new Date());
  const [role, setRole] = useState<SalesRole>(null);
  const [permissions, setPermissions] = useState<Permissions | undefined>(undefined);
  const [branding, setBranding] = useState<Branding | undefined>(undefined);
  const [customers, setCustomers] = useState<MasterRecord[]>([]);
  const [warehouses, setWarehouses] = useState<MasterRecord[]>([]);
  const [products, setProducts] = useState<ProductRecord[]>([]);
  const [stock, setStock] = useState<StockBalance[]>([]);
  const [sales, setSales] = useState<RecentSale[]>([]);
  const [cursors, setCursors] = useState<SalesBrowseCursors>({});
  const [pageBusy, setPageBusy] = useState<SalesBrowseResource | null>(null);
  const [verifiedStock, setVerifiedStock] = useState<string[]>([]);
  const [stockError, setStockError] = useState<string | null>(null);
  const stockLoads = useRef(new Set<string>());
  const [stockAttempt, setStockAttempt] = useState(0);
  const browseGeneration = useRef(0);
  const [pending, setPending] = useState<PendingSale[]>([]);
  const [warehouseId, setWarehouseId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [discount, setDiscount] = useState('');
  const [paid, setPaid] = useState('');
  const [dueDays, setDueDays] = useState(0);
  const [stockProductId, setStockProductId] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [customerSearch, setCustomerSearch] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerLookupBusy, setCustomerLookupBusy] = useState(false);
  const [duplicateCustomers, setDuplicateCustomers] = useState<MasterRecord[]>([]);
  const [duplicateContactKey, setDuplicateContactKey] = useState('');
  const lookupGeneration = useRef(0);
  const [invoiceDate, setInvoiceDate] = useState(() => todayText());
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [linePrices, setLinePrices] = useState<Record<string, string>>({});
  const [lineDiscounts, setLineDiscounts] = useState<Record<string, string>>({});
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [invoiceNote, setInvoiceNote] = useState('');
  const [customerMode, setCustomerMode] = useState<CustomerMode>('anonymous');
  const [fullPayment, setFullPayment] = useState(false);
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [newProductName, setNewProductName] = useState('');
  const [newProductPrice, setNewProductPrice] = useState('');
  const [newProductUnit, setNewProductUnit] = useState('قطعة');
  const [newProductBarcode, setNewProductBarcode] = useState('');
  const [addingProduct, setAddingProduct] = useState(false);
  const [picker, setPicker] = useState<'customers' | 'products' | 'warehouses' | null>(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const [lineWarehouseOverride, setLineWarehouseOverride] = useState<Record<string, string>>({});
  const [changingLineWarehouse, setChangingLineWarehouse] = useState('');
  const [stockOverrideApproved, setStockOverrideApproved] = useState(false);
  const [nextInvoiceNumber, setNextInvoiceNumber] = useState<string | null>(null);
  const [paymentAmounts, setPaymentAmounts] = useState<Record<string, string>>({});
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceFilter, setInvoiceFilter] = useState<'all' | 'paid' | 'partial' | 'unpaid' | 'returned'>('all');
  const [stockFormVisible, setStockFormVisible] = useState(false);
  const [stockSearch, setStockSearch] = useState('');
  const [stockQuantity, setStockQuantity] = useState('');
  const [busy, setBusy] = useState<'sale' | 'stock' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [lastInvoice, setLastInvoice] = useState<SavedInvoice | null>(null);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  const requestKey = `${companyId}:${user.uid}:${view}:${attempt}`;
  const state = loadResult?.key === requestKey ? loadResult.state : 'loading';
  const viewAllowed = !!role && (view === 'stock' ? canManageStock(role, permissions) : view === 'new' ? canSell(role, permissions) : view === 'invoices' ? !!(permissions?.sales || permissions?.dashboard) : !!(permissions?.sales || permissions?.dashboard || permissions?.inventory));

  useEffect(() => {
    let active = true;
    const generation = ++browseGeneration.current;
    stockLoads.current.clear();
    mounted.current = true;
    salesRepository().load(companyId, user.uid, false, { view })
      .then((data) => {
        if (!active) return;
        setPageBusy(null); setRole(data.role);
        setPermissions(data.permissions);
        setCustomers(data.customers);
        setWarehouses(data.warehouses);
        setProducts(data.products);
        setStock(data.stock);
        setSales(data.sales); setCursors(data.cursors); setVerifiedStock([]); setStockError(null);
        setNextInvoiceNumber(data.nextInvoiceNumber);
        setWarehouseId((current) => data.warehouses.some(w => w.id === current) ? current : data.warehouses[0]?.id || '');
        setStockProductId((current) => data.products.some(p=>p.id===current&&p.input.itemType!=='service'&&p.input.status==='active') ? current : data.products.find(p=>p.input.itemType!=='service')?.id || '');
        setReportNow(new Date());
        setLoadResult({ key: requestKey, state: 'ready' });
      })
      .catch(() => {
        if (active) { setPageBusy(null); setLoadResult({ key: requestKey, state: 'error' }); }
      });
    ((view === 'new' || view === 'invoices') ? salesRepository().processPending(companyId, user.uid) : Promise.resolve())
      .then(() => view === 'new' || view === 'invoices' ? salesRepository().loadPending(companyId) : [])
      .then((loaded) => { if (active) setPending(loaded); })
      .catch(() => salesRepository().loadPending(companyId)
        .then((loaded) => { if (active) setPending(loaded); })
        .catch(() => undefined));
    companyRepository().branding(companyId)
      .then((loaded) => { if (active) setBranding(loaded); })
      .catch(() => undefined);
    return () => {
      active = false;
      if (browseGeneration.current === generation) browseGeneration.current += 1;
      mounted.current = false;
    };
  }, [companyId, user.uid, requestKey, view]);

  const loadPage = async (resource: SalesBrowseResource, exact?: string) => {
    if (pageBusy || state !== 'ready' || (!exact && !cursors[resource])) return;
    const generation = browseGeneration.current;
    setPageBusy(resource); setMessage(null);
    try {
      if (resource === 'products' && exact) {
        const result = await productRepository().searchDirect(companyId, exact);
        const found = result.records.filter(record => record.input.status === 'active');
        if (generation !== browseGeneration.current) return;
        setProducts(rows => mergeRows(rows, found));
        setSuccess(found.length ? `تم تحميل ${found.length} صنف مطابق من الشركة؛ قد توجد نتائج أخرى في الصفحات.` : 'لا يوجد تطابق مباشر. يمكنك متابعة تحميل الصفحات للبحث الجزئي.');
        return;
      }
      const page = await salesRepository().load(companyId, user.uid, false,
        { view, only: resource, ...(exact ? { exact } : { after: cursors[resource] ?? undefined }) });
      if (generation !== browseGeneration.current) return;
      if (resource === 'customers') setCustomers(rows => mergeRows(rows, page.customers));
      if (resource === 'warehouses') setWarehouses(rows => mergeRows(rows, page.warehouses));
      if (resource === 'products') setProducts(rows => mergeRows(rows, page.products));
      if (resource === 'stock') setStock(rows => mergeRows(rows, page.stock));
      if (resource === 'sales') setSales(rows => mergeRows(rows, page.sales).sort((a,b) => (b.createdAt?.getTime() ?? 0)-(a.createdAt?.getTime() ?? 0)));
      if (!exact) setCursors(current => ({ ...current, [resource]: page.cursors[resource] ?? null }));
      if (exact) setSuccess(page.sales.length ? `تم تحميل ${page.sales.length} فاتورة مطابقة مباشرة. تابع الصفحات للنتائج الجزئية.` : 'لا يوجد تطابق مباشر؛ تابع الصفحات أو ابحث برقم الفاتورة الكامل.');
    } catch { if (generation === browseGeneration.current) setMessage('تعذر تحميل نتائج إضافية. حاول مرة أخرى.'); }
    finally { if (generation === browseGeneration.current) setPageBusy(null); }
  };
  // Resolve only the IDs in a loaded balance page, not the entire catalog.
  const stockMetadataIds = useRef(new Set<string>());
  useEffect(() => { stockMetadataIds.current.clear(); }, [requestKey]);
  useEffect(() => {
    if (view !== 'stock' || state !== 'ready') return;
    const generation = browseGeneration.current;
    const productIds = [...new Set(stock.map(row => row.productId))].filter(id => !products.some(item => item.id === id) && !stockMetadataIds.current.has('p:'+id));
    const warehouseIds = [...new Set(stock.map(row => row.warehouseId))].filter(id => !warehouses.some(item => item.id === id) && !stockMetadataIds.current.has('w:'+id));
    productIds.forEach(id => stockMetadataIds.current.add('p:'+id)); warehouseIds.forEach(id => stockMetadataIds.current.add('w:'+id));
    if (!productIds.length && !warehouseIds.length) return;
    void Promise.all([
      Promise.all(productIds.map(id => productRepository().getById(companyId,id).catch(() => null))),
      Promise.all(warehouseIds.map(id => masterDataRepository().getById(companyId,'warehouses',id).catch(() => null))),
    ]).then(([p,w]) => { if (generation !== browseGeneration.current) return;
      setProducts(rows => mergeRows(rows,p.filter((row): row is ProductRecord => !!row)));
      setWarehouses(rows => mergeRows(rows,w.filter((row): row is MasterRecord => !!row)));
    });
  }, [companyId, requestKey, state, stock, products, warehouses, view]);

  // Stock of one product in every warehouse, largest first.
  const stockByWarehouse = (productId: string) => warehouses
    .map((warehouse) => ({
      warehouseId: warehouse.id,
      warehouseName: warehouse.values.name ?? '',
      quantity: stock.find(
        (item) => item.warehouseId === warehouse.id && item.productId === productId,
      )?.quantity ?? 0,
    }))
    .sort((a, b) => b.quantity - a.quantity);
  const stockSummary = (product: ProductRecord) => {
    if (product.input.itemType === 'service') return 'خدمة بدون مخزون';
    if (view === 'stock') return `الوحدة: ${product.input.unit}`;
    if (view === 'new' && !verifiedStock.includes(product.id)) return 'يُتحقق من الرصيد عند إضافة الصنف';
    if (warehouses.length === 0) {
      return `🏬 لا يوجد مخزن مسجل بعد · المخزون: 0 ${product.input.unit}`;
    }
    const balances = stockByWarehouse(product.id)
      .map((entry) => `${entry.warehouseName.trim() || 'مخزن بدون اسم'}: ${numberFormat.format(entry.quantity)}`)
      .join(' · ');
    return `🏬 المخزون في ${balances} ${product.input.unit}`;
  };
  // Warehouse a line deducts from: manual override, else first warehouse
  // with enough stock, else the largest balance, else the default warehouse.
  const chosenWarehouseFor = (product: ProductRecord) => {
    const needed = parseAmount(quantities[product.id] ?? '') || 1;
    const override = lineWarehouseOverride[product.id];
    if (override && warehouses.some((w) => w.id === override)) return override;
    const balances = stockByWarehouse(product.id);
    const preferred = balances.find(entry => entry.warehouseId === warehouseId && entry.quantity >= needed);
    return preferred?.warehouseId ?? balances.find(entry => entry.quantity >= needed)?.warehouseId
      ?? warehouseId ?? balances[0]?.warehouseId;
  };

  const linePriceOf = (product: ProductRecord) => {
    const edited = linePrices[product.id];
    return edited === undefined ? parseAmount(product.input.salePrice) : parseAmount(edited);
  };
  const lineDiscountOf = (product: ProductRecord) => parseAmount(lineDiscounts[product.id] ?? '');
  const totals = useMemo(() => {
    let subtotal = 0;
    let lineDiscountTotal = 0;
    let itemCount = 0;
    for (const product of products) {
      const quantity = parseAmount(quantities[product.id] ?? '');
      const edited = linePrices[product.id];
      const price = edited === undefined
        ? parseAmount(product.input.salePrice) : parseAmount(edited);
      const lineDiscount = parseAmount(lineDiscounts[product.id] ?? '');
      if (Number.isSafeInteger(quantity) && quantity > 0 && Number.isSafeInteger(price)) {
        subtotal += quantity * price;
        if (Number.isSafeInteger(lineDiscount)) lineDiscountTotal += lineDiscount;
        itemCount += 1;
      }
    }
    const discountValue = parseAmount(discount);
    const allDiscounts = lineDiscountTotal
      + (Number.isSafeInteger(discountValue) ? discountValue : 0);
    const total = Math.max(0, subtotal - allDiscounts);
    const paidValue = fullPayment ? total : parseAmount(paid);
    const remaining = Number.isSafeInteger(paidValue) ? Math.max(0, total - paidValue) : total;
    return { subtotal, total, remaining, itemCount, lineDiscountTotal, allDiscounts };
  }, [products, quantities, discount, paid, linePrices, lineDiscounts, fullPayment]);


  // Proposal 2 list: table-like rows with status filter + search.
  const saleStatus = (sale: RecentSale) => sale.status === 'returned'
    ? { key: 'returned', label: '↩️ مرتجعة' }
    : sale.status === 'cancelled' ? { key: 'cancelled', label: 'ملغاة' }
      : sale.status === 'draft' ? { key: 'draft', label: 'مسودة' }
      : sale.remainingAmount <= 0
      ? { key: 'paid', label: '✓ مدفوعة' }
      : sale.paidAmount > 0
        ? { key: 'partial', label: '◐ جزئية' }
        : { key: 'unpaid', label: '● غير مدفوعة' };
  const visibleSales = useMemo(() => {
    const q = invoiceSearch.trim().toLowerCase();
    return sales.filter((sale) => {
      if (invoiceFilter !== 'all' && saleStatus(sale).key !== invoiceFilter) return false;
      if (!q) return true;
      return matchesSearch(`${sale.invoiceNumber} ${displayCustomerName(sale)}`, q);
    });
  }, [sales, invoiceSearch, invoiceFilter]);
  const scopedSales = state === 'ready' ? visibleSales : [];
  const invoiceWorkspace = useRecordWorkspace(scopedSales, `${companyId}:${user.uid}:sales`);
  const selectedSale = invoiceWorkspace.selected;
  const invoiceTab = selectedSale ? invoiceWorkspace.tab : 'list';
  const saleCommands = invoiceCommands(selectedSale?.status, state === 'ready' && canSell(role, permissions), busy !== null);
  const stockRows = state === 'ready' ? stock.filter(item => {
    const product = products.find(p => p.id === item.productId);
    const warehouse = warehouses.find(w => w.id === item.warehouseId);
    return product?.input.itemType !== 'service' &&
      matchesSearch(`${product?.input.name ?? item.productId} ${product?.sku ?? ''} ${warehouse?.values.name ?? item.warehouseId}`, stockSearch);
  }) : [];
  const stockWorkspace = useRecordWorkspace(stockRows, `${companyId}:${user.uid}:stock`);
  const selectedBalance = stockWorkspace.selected;
  const stockTab = stockFormVisible ? 'details' : selectedBalance ? stockWorkspace.tab : 'list';
  const balanceFields = (item: StockBalance) => {
    const product = products.find(record => record.id === item.productId);
    const warehouse = warehouses.find(record => record.id === item.warehouseId);
    return [{ label: 'الصنف', value: product?.input.name ?? item.productId },
      { label: 'رمز المنتج', value: product?.sku ?? item.productId },
      { label: 'المخزن', value: warehouse?.values.name ?? item.warehouseId },
      { label: 'الرصيد', value: `${numberFormat.format(item.quantity)} ${product?.input.unit ?? ''}` }];
  };
  const dateText = (date?: Date) => date ? date.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
  const invoiceFields = (sale: RecentSale) => [
    { label: 'رقم الفاتورة', value: sale.invoiceNumber },
    { label: 'العميل', value: displayCustomerName(sale) },
    { label: 'التاريخ', value: dateText(sale.invoiceDate ?? sale.createdAt) },
    { label: 'المخزن', value: sale.warehouseName },
    { label: 'طريقة الدفع', value: paymentMethodLabel(sale.paymentMethod) },
    { label: 'الإجمالي', value: numberFormat.format(sale.total) + ' د.ع' },
    { label: 'المدفوع', value: numberFormat.format(sale.paidAmount) + ' د.ع' },
    { label: 'المتبقي', value: numberFormat.format(sale.remainingAmount) + ' د.ع' },
    { label: 'الاستحقاق', value: dateText(sale.dueDate) },
    { label: 'ملاحظة', value: sale.note || '—' },
  ];
  const salesSummary = useMemo(() => visibleSales
    .filter((sale) => sale.status === 'posted')
    .reduce((sum, sale) => ({
      total: sum.total + sale.total,
      paid: sum.paid + sale.paidAmount,
      remaining: sum.remaining + sale.remainingAmount,
    }), { total: 0, paid: 0, remaining: 0 }), [visibleSales]);

  const selectedCustomer = customers.find((c) => c.id === customerId);
  // Keep the title/name and phone as separate draft fields. A numeric
  // search is never used as a customer's name.
  const typedCustomerName = isPhoneOnlyName(customerSearch) ? '' : customerSearch.trim();
  const typedCustomerPhone = cleanPhone(customerPhone || (isPhoneOnlyName(customerSearch) ? customerSearch : ''));
  const contactDraftKey = JSON.stringify([typedCustomerName, typedCustomerPhone]);
  const customerMatches = useMemo(() => {
    const name = customerSearch.trim();
    const phone = cleanPhone(customerPhone || (isPhoneOnlyName(name) ? name : ''));
    if (!name && !phone) return [];
    return customers.filter(c => !c.incomplete && c.values.status === 'active' && (
      (!!name && !isPhoneOnlyName(name) && matchesSearch(`${c.values.name ?? ''} ${c.id}`, name))
      || (!!phone && matchesPhoneQuery(c.values.phoneNumber, phone))
    )).slice(0, 8);
  }, [customers, customerSearch, customerPhone]);
  const chooseCustomer = (id: string) => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerMode('registered'); setCustomerId(id); setCustomerSearch(''); setCustomerPhone('');
    setDuplicateCustomers([]); setDuplicateContactKey(''); setMessage(null);
  };
  const changeCustomerName = (value: string) => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    // If the user started by typing a phone in the search field, keep it
    // when they replace that query with a real name.
    if (!customerPhone && isPhoneOnlyName(customerSearch) && !isPhoneOnlyName(value) && value.trim()) {
      setCustomerPhone(cleanPhone(customerSearch));
    }
    setCustomerSearch(value); setDuplicateCustomers([]); setDuplicateContactKey('');
  };
  const changeCustomerPhone = (value: string) => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerPhone(normalizeDigits(value)); setDuplicateCustomers([]); setDuplicateContactKey('');
  };
  const applyContactDraft = (values: { name?: string; phone?: string }) => {
    const filled = fillContactForm({ name: typedCustomerName, phoneNumber: typedCustomerPhone }, values);
    changeCustomerName(filled.name);
    changeCustomerPhone(filled.phoneNumber);
  };
  const lookupCompanyCustomers = async (queryOverride?: string) => {
    if (customerLookupBusy || state !== 'ready' || !canSell(role, permissions)) return;
    const raw = queryOverride?.trim();
    const name = raw !== undefined ? (isPhoneOnlyName(raw) ? '' : raw) : typedCustomerName;
    const phone = raw !== undefined ? (isPhoneOnlyName(raw) ? cleanPhone(raw) : '') : typedCustomerPhone;
    if (!name && !phone) return;
    const check = ++lookupGeneration.current; setCustomerLookupBusy(true); setMessage(null);
    try {
      const { records, limited } = await masterDataRepository().searchDirect(companyId, 'customers', phone || name);
      if (!mounted.current || check !== lookupGeneration.current) return;
      const active = records.filter(record => !record.incomplete && record.values.status === 'active');
      setCustomers(current => [...current.filter(record => !active.some(item => item.id === record.id)), ...active]);
      setSuccess(active.length ? `تم العثور على ${active.length} عميل نشط مطابق${limited ? '؛ قد توجد نتائج إضافية.' : '.'}` : 'لا يوجد تطابق مباشر؛ تابع الصفحات للبحث الجزئي.');
      if (records.some(record => record.values.status !== 'active')) setMessage('بعض السجلات المطابقة غير نشطة؛ راجع إدارة العملاء قبل إنشاء سجل مستقل.');
    } catch { if (mounted.current && check === lookupGeneration.current) setMessage('تعذر البحث في جميع العملاء. حاول مجدداً.'); }
    finally { if (mounted.current && check === lookupGeneration.current) setCustomerLookupBusy(false); }
  };
  const productMatches = useMemo(() => {
    const q = productSearch.trim().toLowerCase();
    if (!q) return [];
    return products.filter((product) => matchesSearch(
      `${product.input.name} ${product.sku} ${product.input.barcode}`, q)).slice(0, 8);
  }, [products, productSearch]);
  const invoiceLines = products.filter(
    (product) => (parseAmount(quantities[product.id] ?? '') || 0) > 0,
  );
  const selectedStockIds = invoiceLines.filter(product => product.input.itemType !== 'service').map(product => product.id);
  const stockCheckPending = selectedStockIds.some(id => !verifiedStock.includes(id));
  const selectedStockKey = JSON.stringify(selectedStockIds);
  useEffect(() => {
    if (view !== 'new' || state !== 'ready' || stockError) return;
    const generation = browseGeneration.current;
    const ids = (JSON.parse(selectedStockKey) as string[]).filter(id => !verifiedStock.includes(id) && !stockLoads.current.has(id));
    ids.forEach(id => { stockLoads.current.add(id);
      void salesRepository().stockForProduct(companyId,id).then(rows => {
        if (generation !== browseGeneration.current) return;
        setStock(current => mergeRows(current.filter(row => row.productId !== id), rows));
        setVerifiedStock(current => [...new Set([...current,id])]);
      }).catch(() => { if (generation === browseGeneration.current) setStockError('تعذر التحقق من رصيد صنف محدد. حدّث الأرصدة قبل الحفظ.'); })
       .finally(() => { if (generation === browseGeneration.current) stockLoads.current.delete(id); });
    });
  }, [companyId, requestKey, state, view, selectedStockKey, verifiedStock, stockError, stockAttempt]);
  const shortages = invoiceLines
    .filter((product) => product.input.itemType !== 'service' && verifiedStock.includes(product.id))
    .map((product) => {
      const warehouseIdForLine = chosenWarehouseFor(product);
      const available = stock.find(
        (item) => item.warehouseId === warehouseIdForLine && item.productId === product.id,
      )?.quantity ?? 0;
      return {
        product,
        requested: parseAmount(quantities[product.id] ?? '') || 0,
        available,
        warehouseName: warehouses.find((w) => w.id === warehouseIdForLine)?.values.name?.trim() || 'لا يوجد مخزن مسجل',
      };
    })
    .filter((entry) => entry.requested > entry.available);
  const isOwnerOrAdmin = role === 'owner' || role === 'admin';
  const saveBlockedByStock = stockCheckPending || (shortages.length > 0 && !(isOwnerOrAdmin && stockOverrideApproved));
  const draftPaymentIssue = paymentValidation({ mode: customerMode, customerId, total: totals.total, paid: fullPayment ? totals.total : parseAmount(paid), method: paymentMethod });
  const saveDisabled = busy !== null || addingCustomer || addingProduct || !canSell(role, permissions) || totals.itemCount === 0 || !warehouseId || saveBlockedByStock || !!draftPaymentIssue;
  const addProductLine = (productId: string) => {
    setQuantities((current) => ({
      ...current,
      [productId]: String((parseAmount(current[productId] ?? '') || 0) + 1),
    }));
  };
  const pickerWarehouses = warehouses.filter(w => !w.incomplete && w.values.status === 'active' && matchesSearch(`${w.values.name ?? ''} ${w.values.code ?? ''}`, pickerSearch));
  const pickerCustomers = customers.filter((c) => {
    const q = pickerSearch.trim().toLowerCase();
    return !q || (isPhoneOnlyName(q) && matchesPhoneQuery(c.values.phoneNumber, q)) || matchesSearch(`${c.values.name ?? ''} ${c.values.phoneNumber ?? ''} ${c.id}`, q);
  });
  const pickerProducts = products.filter((product) => {
    if (product.input.status !== 'active' || (view === 'stock' && product.input.itemType === 'service')) return false;
    const q = pickerSearch.trim().toLowerCase();
    return !q || matchesSearch(`${product.input.name} ${product.sku} ${product.input.barcode}`, q);
  });

  const refresh = () => setAttempt((value) => value + 1);


  const clearInvoice = () => {
    setQuantities({});
    setShowNewProduct(false); setNewProductName(''); setNewProductPrice(''); setNewProductBarcode('');
    setLinePrices({});
    setLineDiscounts({});
    setDiscount('');
    setPaid('');
    setPaymentMethod('cash');
    setInvoiceNote('');
    setFullPayment(false); setCustomerMode('anonymous');
    setDueDays(0);
    setProductSearch('');
    setCustomerSearch(''); setCustomerPhone(''); setDuplicateCustomers([]); setDuplicateContactKey('');
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerId('');
    setInvoiceDate(todayText());
    setMessage(null);
    setStockOverrideApproved(false); setLineWarehouseOverride({});
  };

  const invoiceDirty = totals.itemCount > 0 || !!customerId || !!customerSearch.trim() || !!customerPhone.trim() ||
    !!discount.trim() || !!paid.trim() || !!invoiceNote.trim() || dueDays > 0 || fullPayment || customerMode === 'registered' ||
    invoiceDate !== todayText() || paymentMethod !== 'cash' || showNewProduct;
  const stockDirty = !!stockQuantity.trim();
  const paymentDirty = Object.values(paymentAmounts).some(value => !!value.trim());
  useWorkspaceDraftGuard(view === 'new' ? invoiceDirty : view === 'stock' ? stockDirty : paymentDirty,
    busy !== null || addingCustomer || addingProduct, () => {
      if (view === 'new') { clearInvoice(); setShowNewProduct(false); setNewProductName(''); setNewProductPrice(''); setNewProductBarcode(''); }
      else if (view === 'stock') setStockQuantity('');
      else setPaymentAmounts({});
    });

  // Customer identity and tender are independent. Changing identity never
  // changes amount or payment method, and cannot silently discard a contact.
  const clearCustomerSelection = () => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerId(''); setCustomerSearch(''); setCustomerPhone('');
    setDuplicateCustomers([]); setDuplicateContactKey(''); setMessage(null);
  };
  const selectAnonymousCustomer = () => {
    const change = () => { clearCustomerSelection(); setCustomerMode('anonymous'); };
    if (customerId || customerSearch.trim() || customerPhone.trim()) {
      confirmRecordAction('بدون عميل مسجل', 'سيتم إلغاء بيانات العميل المختار في المسودة فقط.', change);
    } else change();
  };

  // Add a brand-new product from the invoice screen and put it on the invoice.
  const addNewProduct = async () => {
    const name = newProductName.trim() || productSearch.trim();
    const price = parseAmount(newProductPrice);
    if (!name) { setMessage('اكتب اسم المنتج الجديد.'); return; }
    if (!Number.isSafeInteger(price)) { setMessage('أدخل سعر بيع صحيحاً للمنتج الجديد.'); return; }
    if (addingProduct) return;
    setAddingProduct(true);
    setMessage(null);
    try {
      const id = await productRepository().create(companyId, {
        name, unit: newProductUnit.trim() || 'قطعة', barcode: newProductBarcode.trim(),
        description: '', notes: '', categoryId: '', purchasePrice: '',
        salePrice: String(price), minimumStock: '', status: 'active', itemType: 'product',
      }, user.uid);
      setProducts((current) => [...current, {
        id, sku: 'جديد',
        input: {
          name, unit: newProductUnit.trim() || 'قطعة', barcode: newProductBarcode.trim(),
          description: '', notes: '', categoryId: '', purchasePrice: '',
          salePrice: String(price), minimumStock: '', status: 'active', itemType: 'product',
        },
      }]);
      addProductLine(id);
      setShowNewProduct(false);
      setNewProductName(''); setNewProductPrice(''); setNewProductBarcode('');
      setProductSearch('');
      setSuccess(`أُضيف المنتج «${name}» وانضاف للفاتورة. أدخل كميته بالمخزون لاحقاً من خانة المخزون.`);
    } catch {
      setMessage('تعذر إضافة المنتج الجديد. تحقق من الاتصال والصلاحيات وقواعد Firebase.');
    } finally {
      setAddingProduct(false);
    }
  };

  // Resolve exact company records before creating a new customer. A
  // shared phone / ambiguous name must be selected or explicitly accepted
  // as a separate record. Contact picking itself only pre-fills the draft.
  const addTypedCustomer = async (allowDuplicate = false): Promise<{ id: string; name: string }> => {
    if (!typedCustomerName) throw new SalesValidationError('أدخل اسم العميل أو اختر سجلاً موجوداً بواسطة الرقم.');
    if (typedCustomerName.length > 120 || !validContactPhone(typedCustomerPhone)) {
      throw new SalesValidationError('راجع اسم العميل ورقم الهاتف قبل الحفظ.');
    }
    const repository = masterDataRepository();
    if (!(allowDuplicate && duplicateContactKey === contactDraftKey)) {
      const matches = await repository.findContactRecords(companyId, 'customers',
        { name: typedCustomerName, phone: typedCustomerPhone, exact: true });
      const active = matches.filter(record => !record.incomplete && record.values.status === 'active');
      setCustomers(current => [...current.filter(record => !active.some(item => item.id === record.id)), ...active]);
      // Preserve the established exact-name behavior only when the one
      // matching company record is unambiguous and every supplied field agrees.
      const resolution = resolveExactCustomer(matches, typedCustomerName, typedCustomerPhone);
      if (resolution.kind === 'existing') {
        return { id: resolution.record.id, name: resolution.record.values.name ?? typedCustomerName };
      }
      if (resolution.kind === 'ambiguous') {
        setDuplicateCustomers(matches); setDuplicateContactKey(contactDraftKey);
        throw new SalesValidationError('وجدنا سجلات مطابقة للاسم أو الهاتف. اختر العميل الموجود أو أكد إنشاء سجل مستقل.');
      }
    }
    const values = { name: typedCustomerName, phoneNumber: typedCustomerPhone, status: 'active' as const };
    const id = await repository.save(companyId, 'customers', values, undefined, user.uid);
    setCustomers(current => [...current.filter(record => record.id !== id), { id, incomplete: false, values }]);
    return { id, name: typedCustomerName };
  };
  const addCustomerAndContinue = async (allowDuplicate = false) => {
    if (!typedCustomerName || addingCustomer || busy || !canSell(role, permissions)) return;
    setAddingCustomer(true); setMessage(null);
    try {
      const customer = await addTypedCustomer(allowDuplicate);
      chooseCustomer(customer.id);
      setSuccess(`تم اختيار «${customer.name}». أكمل الفاتورة.`);
    } catch (error) {
      setMessage(error instanceof SalesValidationError ? error.message : 'تعذر التحقق من العميل أو حفظه. تحقق من الاتصال والصلاحيات.');
    } finally { setAddingCustomer(false); }
  };

  const scanBarcode = async () => {
    if (Platform.OS !== 'web') {
      Alert.alert('مسح الباركود', 'مسح الكاميرا على Android وiPhone يحتاج بناءً جديداً للتطبيق. استخدم البحث بالباركود حالياً.');
      return;
    }
    const detectorCtor = (globalThis as Record<string, unknown>).BarcodeDetector as
      (new () => { detect: (source: unknown) => Promise<{ rawValue?: string }[]> }) | undefined;
    if (!detectorCtor || !navigator.mediaDevices?.getUserMedia) {
      Alert.alert('مسح الباركود', 'هذا المتصفح لا يدعم مسح الباركود. اكتب الباركود في البحث.');
      return;
    }
    let stream: MediaStream | null = null;
    const video = document.createElement('video');
    video.setAttribute('playsinline', 'true');
    video.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:9999;background:#000';
    document.body.appendChild(video);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      await video.play();
      const detector = new detectorCtor();
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const codes = await detector.detect(video);
        const value = codes[0]?.rawValue?.trim();
        if (value) {
          const product = products.find((item) => item.input.barcode === value);
          if (product) {
            setQuantities((current) => ({
              ...current,
              [product.id]: String((parseAmount(current[product.id] ?? '') || 0) + 1),
            }));
            setSuccess(`تم مسح «${product.input.name}» وإضافته للفاتورة.`);
          } else {
            setProductSearch(value);
            setMessage('لم يُعثر على منتج بهذا الباركود.');
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      setMessage('انتهت مهلة مسح الباركود. حاول مجدداً.');
    } catch {
      setMessage('تعذر فتح الكاميرا لمسح الباركود.');
    } finally {
      stream?.getTracks().forEach((track) => track.stop());
      video.remove();
    }
  };

  const saveSale = async () => {
    if (busy || addingCustomer || addingProduct || state !== 'ready' || !canSell(role, permissions) || saveBlockedByStock || !warehouseId || totals.itemCount === 0) return;
    setBusy('sale');
    setMessage(null);
    setSuccess(null);
    try {
      const parsedInvoiceDate = parseInvoiceDate(invoiceDate);
      if (!parsedInvoiceDate) {
        setMessage('أدخل تاريخ الفاتورة بصيغة سنة-شهر-يوم، مثال: 2026-12-25.');
        return;
      }
      const effectiveCustomerId = customerMode === 'registered' && selectedCustomer ? customerId : '';
      const effectiveCustomerName = effectiveCustomerId ? customers.find(c => c.id === effectiveCustomerId)?.values.name : 'بدون عميل مسجل';
      const paidAmount = fullPayment ? totals.total : parseAmount(paid);
      const issue = paymentValidation({ mode: customerMode, customerId: effectiveCustomerId,
        total: totals.total, paid: paidAmount, method: paymentMethod });
      if (issue) { setMessage(issue); return; }
      const lineItems = products
        .map((product) => ({
          productId: product.id,
          quantity: parseAmount(quantities[product.id] ?? ''),
          warehouseId: chosenWarehouseFor(product),
          unitPrice: linePriceOf(product),
          discount: lineDiscountOf(product),
        }))
        .filter((item) => item.quantity > 0);
      const firstProductLine = lineItems.find((item) => products.find((p) => p.id === item.productId)?.input.itemType !== 'service');
      const result = await salesRepository().createSale(companyId, user.uid, {
        warehouseId: firstProductLine?.warehouseId || warehouseId,
        customerId: effectiveCustomerId || undefined,
        items: lineItems,
        discount: parseAmount(discount),
        paidAmount,
        allowStockOverride: isOwnerOrAdmin && stockOverrideApproved,
        // Due date counts from the invoice date the user picked.
        dueDate: dueDays > 0 && totals.remaining > 0
          ? addBaghdadDays(parsedInvoiceDate, dueDays)
          : undefined,
        invoiceDate: parsedInvoiceDate,
        paymentMethod,
        note: invoiceNote.trim() || undefined,
      }, {
        createdByName: displayName,
        customerName: effectiveCustomerName,
        warehouseName: warehouses.find((w) => w.id === (firstProductLine?.warehouseId || warehouseId))?.values.name,
        total: totals.total,
        itemsSnapshot: products
          .map((product) => ({
            productId: product.id, productName: product.input.name,
            unit: product.input.unit ?? '',
            quantity: parseAmount(quantities[product.id] ?? ''),
            unitPrice: linePriceOf(product) || 0, discount: lineDiscountOf(product) || 0,
            total: Math.max(0, (linePriceOf(product) || 0)
              * parseAmount(quantities[product.id] ?? '') - (lineDiscountOf(product) || 0)),
          }))
          .filter((item) => item.quantity > 0),
      });
      if (!mounted.current) return;
      setQuantities({});
      setLinePrices({});
      setLineDiscounts({});
      setDiscount('');
      setPaid('');
      setPaymentMethod('cash');
      setInvoiceNote('');
      setFullPayment(false); setCustomerMode('anonymous'); setCustomerSearch(''); setCustomerPhone('');
      setDuplicateCustomers([]); setDuplicateContactKey('');
      setDueDays(0);
      setInvoiceDate(todayText());
      setStockOverrideApproved(false);
      setLineWarehouseOverride({});
      setLastInvoice(result);
      setSuccess(result.queuedOffline
        ? `تم إنشاء سجل مؤقت ${result.invoiceNumber}. ` +
          'لم يُؤكد ترحيل الفاتورة أو خصم المخزون؛ راجع المعلقات بعد الاتصال.'
        : `تم حفظ الفاتورة ${result.invoiceNumber} في قاعدة البيانات بمبلغ ${numberFormat.format(result.total)} د.ع` +
        (result.remainingAmount > 0
          ? `، والباقي ${numberFormat.format(result.remainingAmount)} د.ع أُضيف ديناً على ${result.customerName} تلقائياً.`
            + (result.dueDate
              ? ` تنبيه الاستحقاق ${result.dueDate.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad' })} يظهر بخانة الديون قبل الموعد وعند التأخير.`
              : '')
          : '، مدفوعة بالكامل.'),
      );
      refresh();
    } catch (error) {
      if (mounted.current) {
        const code = (error as { code?: unknown })?.code;
        setMessage(error instanceof SalesValidationError
          ? error.message
          : `تعذر حفظ الفاتورة. تحقق من الاتصال والصلاحيات والمخزون وحاول مجدداً.${typeof code === 'string' ? ` (${code})` : ''}`);
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };


  const recordPayment = async (sale: RecentSale) => {
    if (busy || !canSell(role, permissions) || sale.status !== 'posted' || sale.remainingAmount <= 0) return;
    setBusy('sale');
    setMessage(null);
    setSuccess(null);
    try {
      await salesRepository().receivePayment(
        companyId, user.uid, sale.id, parseAmount(paymentAmounts[sale.id] ?? ''),
      );
      setPaymentAmounts((current) => ({ ...current, [sale.id]: '' }));
      setSuccess(`تم تسجيل دفعة على الفاتورة ${sale.invoiceNumber} وحفظها في قاعدة البيانات.`);
      refresh();
    } catch (error) {
      setMessage(error instanceof SalesValidationError
        ? error.message
        : 'تعذر تسجيل الدفعة. تحقق من الاتصال والصلاحيات.');
    } finally {
      setBusy(null);
    }
  };

  const returnInvoice = async (sale: RecentSale) => {
    if (busy || !canSell(role, permissions) || sale.status !== 'posted') return;
    setBusy('sale');
    setMessage(null);
    setSuccess(null);
    try {
      await salesRepository().returnSale(companyId, user.uid, sale.id);
      setSuccess(`تم إرجاع الفاتورة ${sale.invoiceNumber} ورجعت الكميات إلى المخزون.`);
      refresh();
    } catch (error) {
      setMessage(error instanceof SalesValidationError
        ? error.message
        : 'تعذر إرجاع الفاتورة. تحقق من الاتصال والصلاحيات.');
    } finally {
      setBusy(null);
    }
  };

  const exportSalesCsv = async () => {
    const header = 'رقم الفاتورة,العميل,المخزن,الإجمالي,المدفوع,المتبقي,الحالة';
    const rows = sales.map((sale) => [
      sale.invoiceNumber, sale.customerName, sale.warehouseName,
      sale.total, sale.paidAmount, sale.remainingAmount, sale.status,
    ].map((value) => `"${String(value).replace(/"/g, '""')}"`).join(','));
    const csv = '\uFEFF' + [header, ...rows].join('\n');
    if (Platform.OS === 'web') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'vit-sales.csv';
      link.click();
      URL.revokeObjectURL(url);
      return;
    }
    Alert.alert('تصدير المبيعات', 'استخدم نسخة الويب لتنزيل ملف CSV، أو شارك فاتورة PDF من الهاتف.');
  };

  const saveStock = async () => {
    if (busy || !canManageStock(role, permissions)) return;
    setBusy('stock');
    setMessage(null);
    setSuccess(null);
    try {
      const next = await salesRepository().addStock(companyId, user.uid, {
        warehouseId,
        productId: stockProductId,
        quantity: parseAmount(stockQuantity),
      });
      if (!mounted.current) return;
      const productName = products.find((product) => product.id === stockProductId)?.input.name ?? 'المنتج';
      setStockQuantity(''); setStockFormVisible(false); stockWorkspace.list();
      setSuccess(`تم إدخال المخزون. رصيد «${productName}» في المخزن المختار الآن ${numberFormat.format(next)}.`);
      refresh();
    } catch (error) {
      if (mounted.current) {
        setMessage(error instanceof SalesValidationError
          ? error.message
          : 'تعذر إدخال المخزون. تحقق من الاتصال والصلاحيات وحاول مجدداً.');
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        {view === 'invoices' ? <ErpMaskHeader title="فواتير البيع" selectedLabel={selectedSale?.invoiceNumber} actions={[
          { key: 'new', label: 'فاتورة جديدة', disabled: !saleCommands.create, onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=new')) },
          { key: 'view', disabled: !saleCommands.view, onPress: () => invoiceWorkspace.open() },
                    { key: 'return', disabled: !saleCommands.return,
            onPress: () => { if (!selectedSale) return; const sale = selectedSale;
              confirmRecordAction(`إرجاع الفاتورة ${sale.invoiceNumber}`,
                `سيُعاد المخزون وتصبح الفاتورة مرتجعة؛ لن تُحذف من السجل.${sale.paidAmount > 0 ? ' هذا الإجراء لا يسجل ردّ المبلغ المدفوع؛ تحقق من التسوية المالية أولاً.' : ''}`,
                () => void returnInvoice(sale));
            } },
          { key: 'print', disabled: !saleCommands.print, onPress: () => {
            if (selectedSale) void printInvoice(selectedSale, 'a4', branding).catch(() => setMessage('تعذر تجهيز الفاتورة للطباعة.'));
          } },
        ]} /> : view === 'new' ? <ErpMaskHeader title="فاتورة بيع جديدة" actions={[
          { key: 'back', label: 'قائمة الفواتير', onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=invoices')) },
          { key: 'cancel', label: 'إلغاء المسودة', disabled: busy !== null || addingCustomer || addingProduct || !invoiceDirty,
            onPress: () => confirmRecordAction('إفراغ المسودة', 'ستُمسح بيانات الفاتورة غير المحفوظة فقط.', clearInvoice) },
        ]} /> : view === 'stock' ? <ErpMaskHeader title={stockFormVisible ? 'إدخال كمية مخزون' : 'أرصدة المخزون'} selectedLabel={selectedBalance ? balanceFields(selectedBalance)[0].value : undefined} actions={stockFormVisible ? [
          { key: 'cancel', label: 'إلغاء', disabled: busy !== null, onPress: () => { const cancel = () => { setStockQuantity(''); setStockFormVisible(false); stockWorkspace.list(); }; if (stockDirty) confirmRecordAction('إلغاء إدخال الكمية','ستُمسح الكمية غير المحفوظة.',cancel); else cancel(); } },
        ] : [
          { key: 'new', label: 'إدخال كمية', disabled: state !== 'ready' || !canManageStock(role, permissions) || busy !== null, onPress: () => { setStockQuantity(''); setStockFormVisible(true); stockWorkspace.clear(); } },
          { key: 'view', disabled: !selectedBalance, onPress: () => stockWorkspace.open() },
          { key: 'print', disabled: !selectedBalance, onPress: () => { if (selectedBalance) void printRecord('رصيد المخزون', balanceFields(selectedBalance)); } },
        ]} /> : <ErpMaskHeader title="المبيعات" actions={[
          { key: 'new', label: 'فاتورة جديدة', disabled: state !== 'ready' || !canSell(role, permissions), onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=new')) },
          { key: 'back', label: 'قائمة الفواتير', onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=invoices')) },
        ]} />}
      </View>
      <ScrollView key={`${view}:${view === 'stock' ? stockTab : view === 'invoices' ? invoiceTab : 'form'}`} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.intro}>
          {view === 'new'
            ? 'حدد العميل، أضف الأصناف، ثم راجع الدفع واحفظ الفاتورة.'
            : view === 'invoices'
            ? 'اختر فاتورة من القائمة لعرض التفاصيل أو تسجيل دفعة أو الإرجاع.'
            : view === 'stock'
            ? 'أدخل كمية افتتاحية أو بضاعة مستلمة، وراجع أرصدة المخزون.'
            : 'اختر القسم الذي تريد العمل فيه.'}
        </Text>

        {success && <Text accessibilityRole="alert" style={styles.success}>{success}</Text>}
        {view === 'new' && lastInvoice && !invoiceDirty && <View style={styles.card}><Text style={styles.cardTitle}>آخر فاتورة: {lastInvoice.invoiceNumber}</Text><InvoiceActions invoice={lastInvoice} branding={branding} /></View>}
        {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
        {state === 'loading' && <ActivityIndicator style={styles.loading} color="#246BFD" size="large" />}
        {state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>تعذر تحميل بيانات المبيعات. تحقق من الاتصال أو الصلاحيات.</Text>
            <ActionButton label="إعادة المحاولة" secondary onPress={refresh} />
          </View>
        )}

        {state === 'ready' && viewAllowed && view === 'hub' && (
          <>
            {[
              { icon: '🧾', label: 'فاتورة بيع جديدة', caption: 'بيع وخصم مخزون تلقائياً', href: '/sales?view=new' },
              { icon: '🗂️', label: 'الفواتير الأخيرة والدفعات', caption: 'عرض الفواتير والدفعات', href: '/sales?view=invoices' },
              { icon: '📥', label: 'إدخال كمية مخزون', caption: 'كمية افتتاحية أو بضاعة مستلمة', href: '/sales?view=stock' },
            ].filter(entry => entry.href.includes('stock') ? canManageStock(role, permissions) : entry.href.includes('new') ? canSell(role, permissions) : !!(permissions?.sales || permissions?.dashboard)).map((entry) => (
              <Pressable key={entry.href} accessibilityRole="button"
                onPress={() => router.push(entry.href)} style={styles.hubCard}>
                <View style={styles.hubIcon}><Text style={styles.hubIconText}>{entry.icon}</Text></View>
                <View style={styles.hubText}>
                  <Text style={styles.hubLabel}>{entry.label}</Text>
                  <Text style={styles.detail}>{entry.caption}</Text>
                </View>
                <Text style={styles.hubArrow}>‹</Text>
              </Pressable>
            ))}
          </>
        )}

        {state === 'ready' && !viewAllowed && <Text style={styles.notice}>صلاحيتك الحالية لا تتيح هذا القسم.</Text>}

        {state === 'ready' && viewAllowed && view !== 'hub' && (
          <>
            {view === 'new' && !cursors.warehouses && warehouses.length === 0 && products.length > 0 && (
              <Text style={styles.notice}>
                المنتج موجود، لكن لا يوجد مخزن مسجل بعد. أضف مخزناً واحداً من إدارة النشاط في الرئيسية حتى تُحفظ الفاتورة ويُخصم المخزون منه.
              </Text>
            )}
            {view === 'new' && warehouses.length > 0 && !cursors.products && products.length === 0 && (
              <Text style={styles.notice}>
                المخزن موجود، لكن لا يوجد منتج بعد. أضف منتجاً واحداً على الأقل أو أنشئه من خانة «منتج جديد» هنا.
              </Text>
            )}
            {view === 'new' && !cursors.warehouses && warehouses.length === 0 && !cursors.products && products.length === 0 && (
              <Text style={styles.notice}>
                قبل إنشاء فاتورة، أضف مخزناً ومنتجاً واحداً على الأقل من إدارة النشاط في الرئيسية.
              </Text>
            )}
            {view === 'new' && !canSell(role, permissions) && (
              <Text style={styles.notice}>صلاحيتك الحالية لا تتيح إنشاء فواتير البيع.</Text>
            )}

            {view === 'new' && (
            <View style={styles.card} pointerEvents={busy !== null || addingCustomer || addingProduct ? 'none' : 'auto'}>
              <View style={styles.invoiceHead}>
                <Text style={styles.invoiceNumberBadge}>
                  {nextInvoiceNumber ? `رقم الفاتورة: ${nextInvoiceNumber}` : 'فاتورة جديدة'}
                </Text>
              </View>

              <Text style={styles.label}>العميل</Text>
              <View style={styles.chips}>
                <Chip label="بدون عميل مسجل" active={customerMode === 'anonymous'} onPress={selectAnonymousCustomer} />
                <Chip label="عميل مسجل" active={customerMode === 'registered'} onPress={() => setCustomerMode('registered')} />
              </View>
              {customerMode === 'anonymous' ? <Text style={styles.detail}>لا يحتاج البيع المدفوع بالكامل إلى سجل عميل. للمتبقي اختر عميلاً مسجلاً. سجل الدفع صراحةً قبل الحفظ.</Text> : selectedCustomer ? (
                <View style={styles.selectedRow}>
                  <View style={styles.productInfo}>
                    <Text style={styles.productName}>👤 {selectedCustomer.values.name}</Text>
                    <Text style={styles.detail}>
                      {selectedCustomer.values.phoneNumber || 'بدون هاتف'} · ID: {selectedCustomer.id}
                    </Text>
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel="إلغاء اختيار العميل"
                    onPress={clearCustomerSelection} style={styles.clearSearch}>
                    <Text style={styles.clearSearchText}>×</Text>
                  </Pressable>
                </View>
              ) : (
                <>
                  <ContactPickerButton currentName={typedCustomerName} currentPhone={typedCustomerPhone}
                    disabled={busy !== null || addingCustomer || !canSell(role, permissions)}
                    onApply={applyContactDraft} />
                  <View style={styles.searchRow}>
                    <TextInput editable={busy === null && !addingCustomer}
                      accessibilityLabel="اسم العميل" value={customerSearch}
                      onChangeText={changeCustomerName}
                      onSubmitEditing={() => void lookupCompanyCustomers()}
                      placeholder="اسم العميل أو رقم السجل" placeholderTextColor="#718096" style={styles.input} />
                    {!!customerSearch.length && <Pressable accessibilityRole="button" accessibilityLabel="مسح اسم العميل"
                      onPress={() => changeCustomerName('')} style={styles.clearSearch}>
                      <Text style={styles.clearSearchText}>×</Text>
                    </Pressable>}
                  </View>
                  <Text style={styles.label}>رقم هاتف العميل (اختياري)</Text>
                  <TextInput editable={busy === null && !addingCustomer} accessibilityLabel="رقم هاتف العميل"
                    value={customerPhone} onChangeText={changeCustomerPhone} onSubmitEditing={() => void lookupCompanyCustomers()}
                    keyboardType="phone-pad" placeholder="07701234567 أو +964..." placeholderTextColor="#718096"
                    maxLength={40} style={styles.input} />
                  {(typedCustomerName || typedCustomerPhone) && <ActionButton label={customerLookupBusy ? 'جارٍ البحث في الشركة...' : 'بحث مباشر بالاسم أو الرقم'}
                    disabled={customerLookupBusy || busy !== null || addingCustomer} secondary onPress={() => void lookupCompanyCustomers()} />}
                  {customerMatches.map(customer => (
                    <Pressable key={customer.id} accessibilityRole="button" accessibilityLabel={`اختيار ${customer.values.name}`}
                      disabled={busy !== null || addingCustomer} onPress={() => chooseCustomer(customer.id)} style={styles.matchRow}>
                      <Text style={styles.productName}>{customer.values.name}</Text>
                      <Text style={styles.detail}>{customer.values.phoneNumber || 'بدون هاتف'} · ID: {customer.id}</Text>
                    </Pressable>
                  ))}
                  {duplicateCustomers.length > 0 && duplicateContactKey === contactDraftKey && <>
                    <Text style={styles.notice}>وجدنا الاسم أو الرقم في سجلات الشركة. لن نغيّر بيانات عميل موجود تلقائياً.</Text>
                    {duplicateCustomers.map(record => <Pressable key={record.id} accessibilityRole="button"
                      disabled={record.incomplete || record.values.status !== 'active' || addingCustomer || busy !== null}
                      onPress={() => chooseCustomer(record.id)} style={styles.matchRow}>
                      <Text style={styles.productName}>{record.values.name || 'اسم غير متاح'}</Text>
                      <Text style={styles.detail}>{record.values.phoneNumber || 'بدون هاتف'} · {record.values.status === 'active' && !record.incomplete ? 'نشط' : 'غير متاح للاختيار'}</Text>
                    </Pressable>)}
                    <ActionButton label="إنشاء عميل مستقل رغم التطابق" secondary
                      disabled={addingCustomer || busy !== null || !typedCustomerName}
                      onPress={() => confirmRecordAction('إنشاء سجل عميل مستقل', 'سيُحفظ العميل في بيانات العملاء حتى لو لم تحفظ الفاتورة. هل تريد المتابعة؟', () => void addCustomerAndContinue(true))} />
                  </>}
                  {typedCustomerPhone && !typedCustomerName && <Text style={styles.detail}>
                    ابحث عن الرقم واختر العميل الموجود، أو أدخل اسماً لإنشاء عميل جديد. لن يُستخدم الرقم اسماً للعميل.
                  </Text>}
                  {typedCustomerName && !(duplicateCustomers.length > 0 && duplicateContactKey === contactDraftKey) && <>
                    <Text style={styles.detail}>يمكن اختيار عميل موجود أو إضافة الاسم والرقم بعد التأكد من عدم وجود تطابق.</Text>
                    <ActionButton label={addingCustomer ? 'جارٍ التحقق...' : `اختيار سجل أو إنشاء «${typedCustomerName}»`}
                      disabled={addingCustomer || busy !== null || !canSell(role, permissions)} onPress={() => confirmRecordAction('اختيار أو إنشاء عميل', 'سنبحث عن سجل مطابق؛ إذا لم يوجد فسيُحفظ عميل جديد مستقلاً حتى لو لم تحفظ الفاتورة.', () => void addCustomerAndContinue())} />
                  </>}
                  <View style={styles.scanRow}>
                    <ActionButton label="اختيار عميل من السجلات" secondary onPress={() => { setPickerSearch(''); setPicker('customers'); }} />
                  </View>
                </>
              )}

              <Text style={styles.label}>تاريخ الفاتورة</Text>
              <View style={styles.searchRow}>
                <TextInput editable={busy === null}
                  accessibilityLabel="تاريخ الفاتورة"
                  value={invoiceDate}
                  onChangeText={setInvoiceDate}
                  placeholder="2026-12-25"
                  placeholderTextColor="#718096"
                  keyboardType="numbers-and-punctuation"
                  style={styles.input}
                />
              </View>
              <View style={styles.chips}>
                <Chip label="اليوم" active={invoiceDate === todayText()}
                  onPress={() => setInvoiceDate(todayText())} />
                <Chip label="أمس" active={invoiceDate === todayText(-1)}
                  onPress={() => setInvoiceDate(todayText(-1))} />
              </View>

              <Text style={styles.label}>المخزن الافتراضي</Text>
              <ActionButton secondary label={warehouses.find(w => w.id === warehouseId)?.values.name || 'اختيار مخزن'} onPress={() => { setPickerSearch(''); setPicker('warehouses'); }} />
              <Text style={styles.detail}>يمكن اختيار مخزن آخر لكل صنف عند الحاجة.</Text>
              <Text style={styles.label}>المنتجات والخدمات</Text>
              <View style={styles.searchRow}>
                <TextInput editable={busy === null}
                  accessibilityLabel="بحث عن منتج"
                  value={productSearch}
                  onChangeText={setProductSearch}
                  onSubmitEditing={() => void loadPage('products', productSearch)}
                  placeholder="🔎 ابحث بالاسم أو SKU أو الباركود"
                  placeholderTextColor="#718096"
                  style={styles.input}
                />
                {productSearch.length > 0 && (
                  <Pressable accessibilityRole="button" accessibilityLabel="مسح البحث"
                    onPress={() => setProductSearch('')} style={styles.clearSearch}>
                    <Text style={styles.clearSearchText}>×</Text>
                  </Pressable>
                )}
              </View>
              {!!productSearch.trim() && <ActionButton label="بحث مباشر في سجلات الأصناف" secondary disabled={pageBusy !== null} onPress={() => void loadPage('products', productSearch)} />}
              {productMatches.map((product) => (
                <Pressable key={product.id} accessibilityRole="button"
                  accessibilityLabel={`إضافة ${product.input.name} للفاتورة`}
                  onPress={() => { addProductLine(product.id); setProductSearch(''); }}
                  style={styles.matchRow}>
                  <Text style={styles.productName}>
                    {product.input.itemType === 'service' ? '🛎️' : '📦'} {product.input.name}
                  </Text>
                  <Text style={styles.detail}>
                    {stockSummary(product)}
                    {' · '}SKU {product.sku} · {numberFormat.format(parseAmount(product.input.salePrice) || 0)} د.ع
                  </Text>
                </Pressable>
              ))}
              {productSearch.trim() && productMatches.length === 0 && (
                <Text style={styles.detail}>
                  لا يوجد منتج مطابق. أضفه كمنتج جديد من نفس الشاشة أو جرّب «اختيار صنف من السجلات».
                </Text>
              )}
              <View style={styles.scanRow}>
                <ActionButton label="اختيار صنف من السجلات" secondary
                  onPress={() => { setPickerSearch(''); setPicker('products'); }} />
                <ActionButton label="▦ مسح باركود بالكاميرا" secondary onPress={() => void scanBarcode()} />
                <ActionButton label="➕ منتج جديد" secondary
                  onPress={() => {
                    setNewProductName(productSearch.trim());
                    setShowNewProduct((v) => !v);
                  }} />
              </View>

              {showNewProduct && (
                <View style={styles.stockWarning}>
                  <Text style={styles.stockWarningTitle}>➕ منتج جديد من نفس الشاشة</Text>
                  <Text style={styles.label}>اسم المنتج</Text>
                  <TextInput editable={busy === null} accessibilityLabel="اسم المنتج الجديد" value={newProductName}
                    onChangeText={setNewProductName} placeholder="اسم المنتج"
                    placeholderTextColor="#718096" style={styles.input} />
                  <Text style={styles.label}>سعر البيع (د.ع)</Text>
                  <TextInput editable={busy === null} accessibilityLabel="سعر المنتج الجديد" value={newProductPrice}
                    onChangeText={setNewProductPrice} keyboardType="number-pad" placeholder="0"
                    placeholderTextColor="#718096" style={styles.input} />
                  <Text style={styles.label}>الوحدة</Text>
                  <TextInput editable={busy === null} accessibilityLabel="وحدة المنتج الجديد" value={newProductUnit}
                    onChangeText={setNewProductUnit} placeholder="قطعة"
                    placeholderTextColor="#718096" style={styles.input} />
                  <Text style={styles.label}>الباركود (اختياري)</Text>
                  <TextInput editable={busy === null} accessibilityLabel="باركود المنتج الجديد" value={newProductBarcode}
                    onChangeText={setNewProductBarcode} placeholder="الباركود"
                    placeholderTextColor="#718096" style={styles.input} />
                  <ActionButton
                    label={addingProduct ? 'جارٍ حفظ الصنف...' : 'إنشاء صنف مستقل وإضافته'}
                    disabled={addingProduct} onPress={() => confirmRecordAction('إنشاء صنف مستقل', 'سيُحفظ الصنف في بيانات المنتجات حتى لو لم تحفظ الفاتورة. إدخال المخزون عملية منفصلة.', () => void addNewProduct())} />
                </View>
              )}

              {invoiceLines.length === 0
                ? <Text style={styles.detail}>لم تُضف منتجات بعد. ابحث أو افتح «اختيار صنف من السجلات» واختر واحداً، ثم الثاني والثالث.</Text>
                : invoiceLines.map((product) => (
                <View key={product.id} style={styles.productRow}>
                  <ProductThumb companyId={companyId} product={product} />
                  <View style={styles.productInfo}>
                    <Text style={styles.productName}>
                      {product.input.itemType === 'service' ? '🛎️' : '📦'} {product.input.name}
                    </Text>
                    <Text style={styles.detail}>
                      مجموع السطر {numberFormat.format(Math.max(0,
                        (linePriceOf(product) || 0) * (parseAmount(quantities[product.id] ?? '') || 0)
                        - (lineDiscountOf(product) || 0)))} د.ع
                    </Text>
                    <View style={styles.searchRow}>
                      <TextInput editable={busy === null}
                        accessibilityLabel={`سعر سطر ${product.input.name}`}
                        value={linePrices[product.id] ?? product.input.salePrice}
                        onChangeText={(text) => setLinePrices(
                          (current) => ({ ...current, [product.id]: text }))}
                        keyboardType="number-pad" placeholder="سعر السطر"
                        placeholderTextColor="#718096" style={styles.input} />
                      <TextInput editable={busy === null}
                        accessibilityLabel={`خصم سطر ${product.input.name}`}
                        value={lineDiscounts[product.id] ?? ''}
                        onChangeText={(text) => setLineDiscounts(
                          (current) => ({ ...current, [product.id]: text }))}
                        keyboardType="number-pad" placeholder="خصم السطر"
                        placeholderTextColor="#718096" style={styles.input} />
                    </View>
                    <Text style={styles.detail}>السعر قابل للتعديل لهذه الفاتورة فقط، وخصم السطر اختياري.</Text>
                    <Text style={styles.detail}>{stockSummary(product)}</Text>
                    {product.input.itemType !== 'service' && (
                      <View style={styles.warehouseLine}>
                        <Text style={styles.warehouseInfo}>
                          يُخصم من: {warehouses.find((w) => w.id === chosenWarehouseFor(product))?.values.name?.trim() || 'لا يوجد مخزن مسجل بعد'}
                        </Text>
                        {warehouses.length > 1 && (
                          <Pressable accessibilityRole="button"
                            onPress={() => setChangingLineWarehouse(
                              changingLineWarehouse === product.id ? '' : product.id)}>
                            <Text style={styles.changeWarehouse}>تغيير</Text>
                          </Pressable>
                        )}
                      </View>
                    )}
                    {changingLineWarehouse === product.id && (
                      <View style={styles.chips}>
                        {stockByWarehouse(product.id).map((entry) => (
                          <Chip key={entry.warehouseId}
                            label={`${entry.warehouseName} (${numberFormat.format(entry.quantity)})`}
                            active={chosenWarehouseFor(product) === entry.warehouseId}
                            onPress={() => {
                              setLineWarehouseOverride((current) => ({
                                ...current, [product.id]: entry.warehouseId,
                              }));
                              setChangingLineWarehouse('');
                            }} />
                        ))}
                      </View>
                    )}
                  </View>
                  <View style={styles.stepper}>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`زيادة كمية ${product.input.name}`}
                      onPress={() => addProductLine(product.id)}
                      style={styles.stepButton}
                    >
                      <Text style={styles.stepText}>+</Text>
                    </Pressable>
                    <TextInput editable={busy === null}
                      accessibilityLabel={`كمية ${product.input.name}`}
                      value={quantities[product.id] ?? ''}
                      onChangeText={(text) => setQuantities((current) => ({ ...current, [product.id]: text }))}
                      keyboardType="number-pad"
                      placeholder="0"
                      placeholderTextColor="#718096"
                      style={styles.quantityInput}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`إنقاص كمية ${product.input.name}`}
                      onPress={() => setQuantities((current) => ({
                        ...current,
                        [product.id]: String(Math.max(0, (parseAmount(current[product.id] ?? '') || 0) - 1)),
                      }))}
                      style={styles.stepButton}
                    >
                      <Text style={styles.stepText}>−</Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`حذف ${product.input.name} من الفاتورة`}
                      onPress={() => setQuantities((current) => ({ ...current, [product.id]: '' }))}
                      style={styles.clearSearch}
                    >
                      <Text style={styles.clearSearchText}>🗑</Text>
                    </Pressable>
                  </View>
                </View>
              ))}

              <Text style={styles.label}>الخصم (د.ع)</Text>
              <TextInput editable={busy === null}
                accessibilityLabel="الخصم"
                value={discount}
                onChangeText={setDiscount}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor="#718096"
                style={styles.input}
              />
              <Text style={styles.label}>المبلغ المستلم (د.ع)</Text>
              <TextInput editable={busy === null && paymentMethod !== 'debt'}
                accessibilityLabel="الواصل"
                value={fullPayment ? String(totals.total) : paid}
                onChangeText={(text) => { setFullPayment(false); setPaid(text); }}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor="#718096"
                style={styles.input}
              />
              <ActionButton
                label="دفع كامل"
                secondary
                disabled={totals.total <= 0 || paymentMethod === 'debt'}
                onPress={() => setFullPayment(true)}
              />
              <Text style={styles.detail}>حالة الدفع: {totals.remaining === 0 ? 'مدفوعة بالكامل' : (fullPayment ? totals.total : parseAmount(paid) || 0) > 0 ? 'مدفوعة جزئياً' : 'غير مدفوعة'}</Text>
              <Text style={styles.label}>طريقة استلام الدفعة</Text>
              <View style={styles.chips}>
                {([
                  { key: 'cash', label: 'نقداً' },
                  { key: 'transfer', label: 'تحويل' },
                  { key: 'debt', label: 'لا توجد دفعة' },
                ] as { key: PaymentMethod; label: string }[]).map((option) => (
                  <Chip key={option.key} label={option.label}
                    active={paymentMethod === option.key}
                    onPress={() => {
                      setPaymentMethod(option.key);
                      if (option.key === 'debt') { setFullPayment(false); setPaid(''); }
                    }} />
                ))}
              </View>
              {paymentMethod === 'debt' && (
                <Text style={styles.detail}>
                  عند وجود متبقٍ يلزم عميل مسجل. إذا استلمت دفعة جزئية اختر نقداً أو تحويل.
                </Text>
              )}
              <Text style={styles.label}>ملاحظة على الفاتورة (اختياري)</Text>
              <TextInput editable={busy === null}
                accessibilityLabel="ملاحظة الفاتورة"
                value={invoiceNote}
                onChangeText={setInvoiceNote}
                placeholder="مثال: توصيل غداً"
                placeholderTextColor="#718096"
                style={styles.input}
              />

              {totals.remaining > 0 && (
                <>
                  <Text style={styles.label}>تاريخ استحقاق المتبقي (اختياري)</Text>
                  <View style={styles.chips}>
                    {[
                      { label: 'بدون تاريخ', days: 0 },
                      { label: 'بعد 7 أيام', days: 7 },
                      { label: 'بعد 14 يوماً', days: 14 },
                      { label: 'بعد 30 يوماً', days: 30 },
                    ].map((option) => (
                      <Chip
                        key={option.days}
                        label={option.label}
                        active={dueDays === option.days}
                        onPress={() => setDueDays(option.days)}
                      />
                    ))}
                  </View>
                </>
              )}

              {totals.remaining > 0 && dueDays > 0 && (
                <Text style={styles.detail}>
                  🔔 تنبيه: الاستحقاق بعد {numberFormat.format(dueDays)} يوم من تاريخ الفاتورة،
                  ويظهر بخانة الديون قبل الموعد بـ3 أيام وعند التأخير.
                </Text>
              )}

              {stockCheckPending && <Text style={styles.notice}>{stockError || 'جارٍ التحقق من أرصدة الأصناف المختارة...'}</Text>}
              {stockError && <ActionButton label="إعادة التحقق من الأرصدة" secondary onPress={() => { setStockError(null); setStockAttempt(v => v + 1); }} />}
              {draftPaymentIssue && <Text style={styles.notice}>{draftPaymentIssue}</Text>}
              {shortages.length > 0 && (
                <View style={styles.stockWarning}>
                  <Text style={styles.stockWarningTitle}>⚠️ تحذير: المخزون غير كافٍ</Text>
                  {shortages.map((entry) => (
                    <Text key={entry.product.id} style={styles.stockWarningText}>
                      {`«${entry.product.input.name}» — المطلوب: ${numberFormat.format(entry.requested)} ${entry.product.input.unit} · المتوفر: ${numberFormat.format(entry.available)} ${entry.product.input.unit}${entry.available <= 0 ? ' (غير موجود بالمخزون حالياً)' : ''} · المخزن: ${entry.warehouseName}.`}
                    </Text>
                  ))}
                  {isOwnerOrAdmin ? (
                    <>
                      <Text style={styles.stockWarningText}>
                        بصفتك صاحب المحل/المدير تقدر توافق وتكمل البيعة وسيصبح المخزون سالباً
                        ويُسجَّل ذلك بالفاتورة، أو تعدّل الكمية/المخزن.
                      </Text>
                      <View style={styles.scanRow}>
                        <Chip
                          label={stockOverrideApproved
                            ? '✓ موافق: إكمال البيعة رغم نقص المخزون'
                            : 'إكمال البيعة رغم نقص المخزون'}
                          active={stockOverrideApproved}
                          onPress={() => setStockOverrideApproved((v) => !v)}
                        />
                        <Chip label="إلغاء الموافقة والتعديل" active={false}
                          onPress={() => setStockOverrideApproved(false)} />
                      </View>
                    </>
                  ) : (
                    <Text style={styles.stockWarningText}>
                      إكمال البيعة رغم نقص المخزون يحتاج موافقة صاحب المحل أو المدير.
                      عدّل الكمية أو اختر مخزناً آخر.
                    </Text>
                  )}
                </View>
              )}

              <View style={styles.totals}>
                <Text style={styles.totalLine}>المجموع قبل الخصم: {numberFormat.format(totals.subtotal)} د.ع</Text>
                {totals.allDiscounts > 0 && (
                  <Text style={styles.totalLine}>
                    الخصم الكلي: {numberFormat.format(totals.allDiscounts)} د.ع
                    {totals.lineDiscountTotal > 0
                      ? ` (منه خصم أسطر ${numberFormat.format(totals.lineDiscountTotal)})` : ''}
                  </Text>
                )}
                <Text style={styles.totalStrong}>المبلغ الكلي: {numberFormat.format(totals.total)} د.ع</Text>
                <Text style={styles.totalLine}>المستلم ({paymentMethodLabel(paymentMethod)}): {numberFormat.format(Math.min(fullPayment ? totals.total : parseAmount(paid) || 0, totals.total))} د.ع</Text>
                <Text style={styles.totalLine}>
                  الباقي: {numberFormat.format(totals.remaining)} د.ع
                  {totals.remaining > 0 ? ' — ينضاف ديناً على العميل تلقائياً' : ''}
                </Text>
              </View>

            </View>
            )}

            {view === 'stock' && (
            <>
            {!stockFormVisible && <RecordTabs busy={busy !== null} tab={stockTab} count={stockRows.length}
              detailsEnabled={stockFormVisible || !!selectedBalance} listEnabled={!stockFormVisible} detailsLabel={stockFormVisible ? 'إدخال كمية' : 'تفاصيل الرصيد'}
              onList={() => { const showList = () => { setStockQuantity(''); setStockFormVisible(false); stockWorkspace.list(); };
                if (stockDirty) confirmRecordAction('ترك إدخال المخزون', 'سيُمسح حقل الكمية غير المحفوظ.', showList); else showList(); }}
              onDetails={() => { if (selectedBalance) stockWorkspace.open(); }} />}
            {stockFormVisible && <View style={styles.card}>
              <Text style={styles.cardTitle}>بيانات حركة المخزون</Text>
              <Text style={styles.detail}>
                استخدمها للكمية الافتتاحية أو عند استلام بضاعة، وستُسجل كحركة مخزون في المخزن المختار.
              </Text>
              <Text style={styles.label}>المخزن</Text>
              <ActionButton secondary label={warehouses.find(w => w.id === warehouseId)?.values.name || 'اختيار مخزن'} onPress={() => { setPickerSearch(''); setPicker('warehouses'); }} />
              {!canManageStock(role, permissions) && <Text style={styles.notice}>صلاحيتك الحالية لا تتيح إدخال المخزون.</Text>}
              <Text style={styles.label}>الصنف</Text>
              <ActionButton secondary label={products.find(p => p.id === stockProductId)?.input.name || 'اختيار صنف'} onPress={() => { setPickerSearch(''); setPicker('products'); }} />
              <Text style={styles.label}>الكمية المضافة</Text>
              <TextInput
                accessibilityLabel="الكمية المضافة للمخزون" editable={busy === null}
                value={stockQuantity}
                onChangeText={setStockQuantity}
                keyboardType="number-pad"
                placeholder="مثال: 100"
                placeholderTextColor="#718096"
                style={styles.input}
              />
              <ActionButton
                label={busy === 'stock' ? 'جارٍ إدخال المخزون...' : 'إضافة الكمية إلى المخزون'}
                disabled={busy !== null || !canManageStock(role, permissions) || !warehouseId || !stockProductId || !(parseAmount(stockQuantity) > 0)}
                onPress={() => void saveStock()}
              />
            </View>}
            {stockTab === 'list' && <>
              <TextInput value={stockSearch} onChangeText={value => { setStockSearch(value); stockWorkspace.clear(); }}
                placeholder="ابحث عن صنف أو مخزن" style={styles.input} accessibilityLabel="بحث في أرصدة المخزون" />
              <Text style={styles.detail}>الأرصدة المحمّلة: {stock.length} · البحث في السجلات المعروضة.</Text>
              <RecordTable disabled={busy !== null} selectedId={selectedBalance?.id} onSelect={stockWorkspace.select}
                columns={[{ label: 'الصنف', flex: 1.4 }, { label: 'المخزن' }, { label: 'الرصيد' }]}
                rows={stockRows.map(item => {
                  const fields = balanceFields(item);
                  return { id: item.id, label: fields[0].value,
                    cells: [{ value: fields[0].value, secondary: fields[1].value }, { value: fields[2].value }, { value: fields[3].value }] };
                })} />
              {cursors.stock && <ActionButton label={pageBusy === 'stock' ? 'جارٍ التحميل...' : 'تحميل أرصدة إضافية'} secondary disabled={pageBusy !== null || busy !== null} onPress={() => void loadPage('stock')} />}
            </>}
            {stockTab === 'details' && !stockFormVisible && selectedBalance && <>
              <SelectedRecord title={balanceFields(selectedBalance)[0].value} index={stockWorkspace.index}
                total={stockRows.length} onMove={stockWorkspace.move} busy={busy !== null} />
              <DetailFields title="رصيد المخزون" fields={balanceFields(selectedBalance)} />
              <Text style={styles.detail}>الرصيد يُعدّل بحركات المخزون المسجلة فقط، ولا يُحذف مباشرة.</Text>
            </>}
            </>
            )}

            {view === 'invoices' && pending.length > 0 && (
              <View style={styles.card}>
                <Text style={styles.cardTitle}>فواتير أوفلاين معلقة / تعارض مخزون</Text>
                <Text style={styles.detail}>
                  تُرحَّل بالترتيب عند عودة النت. الفاتورة التي لا يكفيها المخزون
                  تبقى هنا للمدير: لا خصم سالب ولا حذف صامت.
                </Text>
                {pending.map((entry) => (
                  <View key={entry.id} style={styles.pendingRow}>
                    <Text style={entry.status === 'conflict' ? styles.pendingConflict : styles.pendingTitle}>
                      {entry.tempNumber} — {displayCustomerName(entry)} — {numberFormat.format(entry.total)} د.ع
                      {entry.status === 'conflict' ? ' (تعارض)' : ' (بانتظار النت)'}
                    </Text>
                    <Text style={styles.detail}>
                      العامل: {entry.createdByName || 'غير معروف'}
                      {entry.conflictProduct
                        ? ` · المنتج: ${entry.conflictProduct} · المطلوب ${entry.conflictRequested} · المتوفر ${entry.conflictAvailable}`
                        : ''}
                    </Text>
                    {entry.conflictMessage && <Text style={styles.detail}>{entry.conflictMessage}</Text>}
                    {(role === 'owner' || role === 'admin') && (
                      <View style={styles.chips}>
                        <Chip label="إلغاء الفاتورة المعلقة" active={false}
                          onPress={() => confirmRecordAction('إلغاء الفاتورة المعلقة', `سيُلغى السجل المؤقت ${entry.tempNumber} فقط.`,
                            () => void salesRepository().cancelPending(companyId, entry.id).then(() => refresh()))} />
                        {entry.status === 'conflict' && (
                          <Chip label="إعادة المحاولة بعد تعديل المخزون" active={false}
                            onPress={() => void salesRepository().retryPending(companyId, entry.id)
                              .then(() => salesRepository().processPending(companyId, user.uid))
                              .then(() => refresh())} />
                        )}
                      </View>
                    )}
                  </View>
                ))}
              </View>
            )}

            {view === 'invoices' && (
            <View style={styles.card}>
              <RecordTabs busy={busy !== null} tab={invoiceTab} count={scopedSales.length} detailsEnabled={!!selectedSale} onList={invoiceWorkspace.list}
                onDetails={() => invoiceWorkspace.open()} detailsLabel="تفاصيل الفاتورة" />
              <Text style={styles.detail}>اختر فاتورة من الجدول. لا يُعدّل أو يُحذف السجل المرحّل مباشرة؛ استخدم الإرجاع عند الحاجة.</Text>
              {invoiceTab === 'list' && <>

              <View style={styles.summaryStrip}>
                <View style={styles.summaryCell}>
                  <Text style={styles.summaryLabel}>مجموع المعروض</Text>
                  <Text style={styles.summaryValue} numberOfLines={1} adjustsFontSizeToFit>{numberFormat.format(salesSummary.total)} د.ع</Text>
                </View>
                <View style={styles.summaryCell}>
                  <Text style={styles.summaryLabel}>المدفوع</Text>
                  <Text style={[styles.summaryValue, styles.summaryPaid]} numberOfLines={1} adjustsFontSizeToFit>{numberFormat.format(salesSummary.paid)} د.ع</Text>
                </View>
                <View style={styles.summaryCell}>
                  <Text style={styles.summaryLabel}>الباقي</Text>
                  <Text style={[styles.summaryValue, styles.summaryRemaining]} numberOfLines={1} adjustsFontSizeToFit>{numberFormat.format(salesSummary.remaining)} د.ع</Text>
                </View>
              </View>

              <TextInput
                accessibilityLabel="بحث في الفواتير"
                value={invoiceSearch}
                onChangeText={value => { setInvoiceSearch(value); invoiceWorkspace.clear(); }}
                onSubmitEditing={() => void loadPage('sales', invoiceSearch)}
                placeholder="رقم الفاتورة أو اسم العميل"
                placeholderTextColor="#718096"
                style={[styles.input, styles.invoiceSearch]}
              />
              <Text style={styles.detail}>الفواتير المحمّلة: {sales.length} · البحث والتصفية في المعروض؛ البحث المباشر برقم الفاتورة أو الاسم الكامل.</Text>
              {!!invoiceSearch.trim() && <ActionButton label="بحث مباشر في الفواتير" secondary disabled={pageBusy !== null} onPress={() => void loadPage('sales', invoiceSearch)} />}
              <View style={[styles.chips, styles.invoiceFilters]}>
                {([
                  { key: 'all', label: 'الكل' },
                  { key: 'paid', label: 'مدفوعة' },
                  { key: 'partial', label: 'جزئية' },
                  { key: 'unpaid', label: 'غير مدفوعة' },
                  { key: 'returned', label: 'مرتجعة' },
                ] as const).map((option) => (
                  <Chip key={option.key} label={option.label}
                    active={invoiceFilter === option.key}
                    onPress={() => { setInvoiceFilter(option.key); invoiceWorkspace.clear(); }} />
                ))}
              </View>

              {sales.length > 0 && (
                <ActionButton label="⬇️ تصدير المبيعات CSV" secondary
                  onPress={() => void exportSalesCsv()} />
              )}

              <RecordTable disabled={busy !== null} selectedId={selectedSale?.id} onSelect={invoiceWorkspace.select}
                columns={[{ label: 'الفاتورة', flex: 1.35 }, { label: 'العميل', flex: 1.2 }, { label: 'المبلغ' }, { label: 'الحالة', flex: 0.9 }]}
                rows={scopedSales.map(sale => {
                  const status = saleStatus(sale);
                  return { id: sale.id, label: `فاتورة ${sale.invoiceNumber} — ${displayCustomerName(sale)}`,
                    cells: [
                      { value: sale.invoiceNumber, secondary: dateText(sale.invoiceDate ?? sale.createdAt) },
                      { value: displayCustomerName(sale) },
                      { value: numberFormat.format(sale.total), secondary: 'د.ع' },
                      { value: status.label.replace(/^[^\p{L}]+/u, ''), tone: status.key === 'paid' ? 'good'
                        : (status.key === 'returned' || status.key === 'cancelled' || status.key === 'draft') ? 'neutral' : 'warning' },
                    ] };
                })} />
              {cursors.sales && <ActionButton label={pageBusy === 'sales' ? 'جارٍ التحميل...' : 'تحميل فواتير أقدم'} secondary disabled={pageBusy !== null || busy !== null} onPress={() => void loadPage('sales')} />}
              {selectedSale && <SelectedRecord title={selectedSale.invoiceNumber} subtitle={displayCustomerName(selectedSale)}
                index={invoiceWorkspace.index} total={scopedSales.length} onMove={invoiceWorkspace.move} busy={busy !== null} />}
              </>}
              {invoiceTab === 'details' && selectedSale && <>
                <SelectedRecord title={selectedSale.invoiceNumber} subtitle={displayCustomerName(selectedSale)}
                  index={invoiceWorkspace.index} total={scopedSales.length} onMove={invoiceWorkspace.move} busy={busy !== null} />
                <DetailFields fields={invoiceFields(selectedSale)} />
                <DetailFields title="الأصناف" fields={selectedSale.items.map(item => ({
                  label: item.productName, value: `${numberFormat.format(item.quantity)} ${item.unit} × ${numberFormat.format(item.unitPrice)} = ${numberFormat.format(item.total)} د.ع`,
                }))} />
                {selectedSale.remainingAmount > 0 && selectedSale.dueDate && <Text style={styles.detail}>
                  الاستحقاق: {debtTiming(selectedSale.dueDate, reportNow) === 'overdue' ? 'متأخر' : debtTiming(selectedSale.dueDate, reportNow) === 'soon' ? 'يستحق خلال 3 أيام' : dateText(selectedSale.dueDate)}
                </Text>}
                {selectedSale.status === 'returned' && <Text style={styles.returnedText}>هذه الفاتورة مرتجعة ورجعت كمياتها للمخزون.</Text>}
                <InvoiceActions invoice={selectedSale} branding={branding} />
                {selectedSale.status === 'posted' && selectedSale.remainingAmount > 0 && canSell(role, permissions) && <>
                  <View style={styles.paymentRow}>
                    <TextInput accessibilityLabel={`مبلغ دفعة ${selectedSale.invoiceNumber}`}
                      value={paymentAmounts[selectedSale.id] ?? ''}
                      onChangeText={text => setPaymentAmounts(current => ({ ...current, [selectedSale.id]: text }))}
                      keyboardType="number-pad" placeholder={`دفعة من المتبقي ${numberFormat.format(selectedSale.remainingAmount)}`}
                      placeholderTextColor="#718096" style={styles.paymentInput} />
                    <Pressable accessibilityRole="button" disabled={busy !== null}
                      onPress={() => void recordPayment(selectedSale)} style={styles.paymentButton}>
                      <Text style={styles.paymentButtonText}>تسجيل دفعة</Text>
                    </Pressable>
                  </View>
                </>}
              </>}
            </View>
            )}
          </>
        )}
      </ScrollView>

      {state === 'ready' && viewAllowed && view === 'new' && (
        <View style={styles.stickyBar}>
          <View style={styles.stickyInfo}>
            <Text style={styles.stickyTotal}>{numberFormat.format(totals.total)} د.ع</Text>
            <Text style={styles.stickyMeta}>
              {numberFormat.format(totals.itemCount)} صنف · متبقي {numberFormat.format(totals.remaining)} د.ع
            </Text>
          </View>
          <Pressable accessibilityRole="button"
            disabled={saveDisabled}
            accessibilityState={{ disabled: saveDisabled }}
            onPress={() => void saveSale()} style={[styles.stickySave, saveDisabled && styles.disabled]}>
            <Text style={styles.stickySaveText}>{busy === 'sale' ? 'جارٍ الحفظ...' : 'حفظ الفاتورة'}</Text>
          </Pressable>
        </View>
      )}

      <Modal visible={picker !== null} animationType="slide"
        onRequestClose={() => setPicker(null)}>
        <SafeAreaView style={styles.safe}>
          <View style={styles.pickerContent}>
            <View style={styles.top}>
              <ActionButton label="إغلاق ✕" secondary onPress={() => setPicker(null)} />
              <Text style={styles.title}>
                {picker === 'customers' ? 'اختيار عميل' : picker === 'warehouses' ? 'اختيار مخزن' : 'اختيار صنف'}
              </Text>
            </View>
            <TextInput
              accessibilityLabel="بحث في القائمة"
              value={pickerSearch}
              onChangeText={value => { lookupGeneration.current += 1; setCustomerLookupBusy(false); setPickerSearch(value); }}
              onSubmitEditing={() => { if (picker === 'customers') void lookupCompanyCustomers(pickerSearch); else if (picker === 'products') void loadPage('products', pickerSearch); }}
              placeholder={picker === 'customers'
                ? '🔎 ابحث بالاسم أو الهاتف أو ID'
                : picker === 'warehouses' ? 'ابحث عن اسم أو رمز المخزن' : 'ابحث بالاسم أو رمز الصنف أو الباركود'}
              placeholderTextColor="#718096"
              style={[styles.input, styles.pickerSearch]}
            />
            {picker === 'customers' && !!pickerSearch.trim() && (
              <ActionButton label={customerLookupBusy ? 'جارٍ البحث...' : 'بحث مباشر في سجلات العملاء'}
                disabled={customerLookupBusy} secondary onPress={() => void lookupCompanyCustomers(pickerSearch)} />
            )}
            {picker === 'products' && !!pickerSearch.trim() && <ActionButton label="بحث مباشر في الأصناف" secondary disabled={pageBusy !== null} onPress={() => void loadPage('products', pickerSearch)} />}
            <Text style={styles.detail}>البحث في السجلات المحمّلة، ويمكنك تحميل المزيد.</Text>
            <ScrollView keyboardShouldPersistTaps="handled">
              {picker === 'customers'
                ? pickerCustomers.map((customer) => (
                  <Pressable key={customer.id} accessibilityRole="button"
                    onPress={() => { chooseCustomer(customer.id); setPicker(null); }}
                    style={styles.matchRow}>
                    <Text style={styles.productName}>{customer.values.name}</Text>
                    <Text style={styles.detail}>
                      {customer.values.phoneNumber || 'بدون هاتف'} · ID: {customer.id}
                    </Text>
                  </Pressable>
                ))
                : picker === 'warehouses' ? pickerWarehouses.map(w => <Pressable key={w.id} accessibilityRole="button" onPress={() => { setWarehouseId(w.id); setPicker(null); }} style={styles.matchRow}><Text style={styles.productName}>{w.values.name}</Text><Text style={styles.detail}>{w.values.code}</Text></Pressable>)
                : pickerProducts.map((product) => (
                  <Pressable key={product.id} accessibilityRole="button"
                    accessibilityLabel={view === 'stock' ? `اختيار ${product.input.name}` : `إضافة ${product.input.name} للفاتورة`}
                    onPress={() => { if (view === 'stock') setStockProductId(product.id); else addProductLine(product.id); setPicker(null); }}
                    style={styles.matchRow}>
                    <ProductThumb companyId={companyId} product={product} />
                    <Text style={styles.productName}>
                      {product.input.itemType === 'service' ? '🛎️' : '📦'} {product.input.name}
                      {(parseAmount(quantities[product.id] ?? '') || 0) > 0
                        ? `  ✓ ×${numberFormat.format(parseAmount(quantities[product.id] ?? '') || 0)}` : ''}
                    </Text>
                    <Text style={styles.detail}>
                      {stockSummary(product)}
                      {' · '}رمز {product.sku}{view === 'new' ? ` · ${numberFormat.format(parseAmount(product.input.salePrice) || 0)} د.ع` : ''}
                    </Text>
                  </Pressable>
                ))}
              {picker === 'customers' && pickerCustomers.length === 0 && (
                <Text style={styles.detail}>لا يوجد عملاء مطابقون في السجلات المحمّلة.</Text>
              )}
              {picker === 'warehouses' && pickerWarehouses.length === 0 && <Text style={styles.detail}>لا توجد مخازن مطابقة في السجلات المحمّلة.</Text>}
              {picker === 'products' && pickerProducts.length === 0 && (
                <Text style={styles.detail}>لا توجد أصناف مطابقة في السجلات المحمّلة.</Text>
              )}
              {picker && cursors[picker] && <ActionButton label={pageBusy === picker ? 'جارٍ التحميل...' : 'تحميل سجلات إضافية'} secondary disabled={pageBusy !== null || busy !== null} onPress={() => void loadPage(picker)} />}
            </ScrollView>
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, width: '100%', maxWidth: '100%', overflow: 'hidden', backgroundColor: '#F6F8FC' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: {
    width: '100%', maxWidth: 960, alignSelf: 'center',
    paddingHorizontal: 14, paddingTop: 18, paddingBottom: 32,
  },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 10, width: '100%' },
  title: { flex: 1, minWidth: 0, color: '#14213D', fontSize: 18, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  intro: { color: '#718096', fontSize: 13, textAlign: 'right', writingDirection: 'rtl', marginTop: 8, lineHeight: 19 },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 12, marginTop: 14, width: '100%', maxWidth: '100%', overflow: 'hidden' },
  pendingRow: { borderTopColor: '#E8ECF3', borderTopWidth: 1, paddingTop: 12, marginTop: 12 },
  pendingTitle: { color: '#A85B16', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  pendingConflict: { color: '#B3261E', fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  cardTitle: { flexShrink: 1, minWidth: 0, color: '#14213D', fontSize: 15, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl' },
  hubCard: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 14,
    backgroundColor: '#fff', borderRadius: 18, padding: 18, marginTop: 14,
    shadowColor: '#14213D', shadowOpacity: 0.08, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
    elevation: 3,
  },
  hubIcon: {
    width: 56, height: 56, borderRadius: 16, backgroundColor: '#EEF4FF',
    alignItems: 'center', justifyContent: 'center',
  },
  hubIconText: { fontSize: 26 },
  hubText: { flex: 1, minWidth: 0 },
  hubLabel: { color: '#14213D', fontSize: 14, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  hubArrow: { color: '#246BFD', fontSize: 22, fontWeight: '900' },
  invoiceHead: {
    flexDirection: 'row-reverse', justifyContent: 'space-between',
    alignItems: 'center', gap: 10, flexWrap: 'wrap',
  },
  invoiceNumberBadge: {
    color: '#246BFD', backgroundColor: '#EEF4FF', borderRadius: 999,
    paddingHorizontal: 10, paddingVertical: 5, fontSize: 12, fontWeight: '800', overflow: 'hidden', flexShrink: 1,
  },
  warehouseLine: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 10, marginTop: 8, flexWrap: 'wrap',
  },
  warehouseInfo: { flexShrink: 1, minWidth: 0, color: '#718096', fontSize: 12, textAlign: 'right', writingDirection: 'rtl' },
  changeWarehouse: { color: '#246BFD', fontSize: 12, fontWeight: '800' },
  selectedRow: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 12,
    backgroundColor: '#E4F8F1', borderRadius: 12, padding: 12,
  },
  matchRow: {
    backgroundColor: '#F6F8FC', borderColor: '#E8ECF3', borderWidth: 1,
    borderRadius: 12, padding: 12, marginTop: 8,
  },
  pickerContent: {
    flex: 1, width: '100%', maxWidth: 720, alignSelf: 'center',
    paddingHorizontal: 14, paddingTop: 18, paddingBottom: 24,
  },
  pickerSearch: { marginTop: 14, marginBottom: 6, flexGrow: 0 },
  productThumb: {
    width: 52, height: 52, borderRadius: 12,
    backgroundColor: '#EEF2F8', alignSelf: 'flex-end', marginBottom: 6,
  },
  stockWarning: {
    backgroundColor: '#FFF3E0', borderColor: '#EF9847', borderWidth: 1,
    borderRadius: 12, padding: 14, marginTop: 16,
  },
  stockWarningTitle: { color: '#A85B16', fontSize: 14, fontWeight: '900', textAlign: 'right' },
  stockWarningText: { color: '#7A4A12', fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 6, lineHeight: 19, flexShrink: 1 },
  label: { color: '#263853', fontSize: 13, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', marginTop: 14, marginBottom: 7 },
  chips: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 7, width: '100%' },
  chip: {
    backgroundColor: '#EEF4FF', borderColor: '#D8E0EB', borderWidth: 1,
    borderRadius: 999, paddingHorizontal: 11, paddingVertical: 8, maxWidth: '100%', flexShrink: 1,
  },
  chipActive: { backgroundColor: '#246BFD', borderColor: '#246BFD' },
  chipText: { color: '#246BFD', fontSize: 12, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  chipTextActive: { color: '#fff' },
  productRow: {
    flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between',
    flexWrap: 'wrap', width: '100%', maxWidth: '100%',
    gap: 10, borderTopColor: '#E8ECF3', borderTopWidth: 1, paddingVertical: 12,
  },
  productInfo: { flexGrow: 1, flexShrink: 1, flexBasis: 210, minWidth: 0, maxWidth: '100%' },
  productName: { color: '#14213D', fontSize: 13, fontWeight: '700', textAlign: 'right', writingDirection: 'rtl', flexShrink: 1 },
  detail: { color: '#43516A', fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 5, lineHeight: 18, flexShrink: 1 },
  stepper: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, maxWidth: '100%' },
  stepButton: {
    width: 36, height: 42, borderRadius: 10, backgroundColor: '#246BFD',
    alignItems: 'center', justifyContent: 'center',
  },
  stepText: { color: '#fff', fontSize: 19, fontWeight: '900' },
  quantityInput: {
    width: 52, minWidth: 0, borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 10,
    padding: 11, color: '#14213D', textAlign: 'center', fontSize: 15, fontWeight: '700',
    backgroundColor: '#F6F8FC',
  },
  searchRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 7, width: '100%', maxWidth: '100%' },
  clearSearch: { width: 40, height: 40, flexShrink: 0, borderRadius: 10, backgroundColor: '#FDECEA', alignItems: 'center', justifyContent: 'center' },
  clearSearchText: { color: '#C0394B', fontSize: 19, fontWeight: '900' },
  scanRow: { flexDirection: 'row-reverse', gap: 8, marginTop: 10, flexWrap: 'wrap' },
  input: { flex: 1, flexShrink: 1, minWidth: 0, maxWidth: '100%',
    borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 10, padding: 10,
    color: '#14213D', textAlign: 'right', fontSize: 13, backgroundColor: '#F6F8FC',
  },
  primaryButton: { backgroundColor: '#246BFD', borderRadius: 12, padding: 13, marginTop: 14, alignItems: 'center', width: '100%', maxWidth: '100%' },
  primaryText: { color: '#fff', fontWeight: '800', fontSize: 13, textAlign: 'center', flexShrink: 1 },
  secondaryButton: { backgroundColor: '#EEF4FF', borderRadius: 12, padding: 11, marginTop: 10, alignItems: 'center', maxWidth: '100%', flexShrink: 1 },
  secondaryText: { color: '#246BFD', fontSize: 12, fontWeight: '700', textAlign: 'center', flexShrink: 1 },
  disabled: { opacity: 0.5 },
  totals: { backgroundColor: '#F6F8FC', borderRadius: 12, padding: 14, marginTop: 16 },
  totalLine: { color: '#43516A', fontSize: 13, textAlign: 'right', writingDirection: 'rtl', marginTop: 4 },
  totalStrong: { color: '#14213D', fontSize: 14, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl', marginTop: 6 },
  notice: {
    color: '#806018', backgroundColor: '#FFF8E7', borderRadius: 10,
    padding: 11, fontSize: 12, textAlign: 'right', writingDirection: 'rtl', marginTop: 12, lineHeight: 19,
  },
  success: {
    color: '#0B6B4F', backgroundColor: '#E4F8F1', borderRadius: 10,
    padding: 12, textAlign: 'right', marginTop: 12, lineHeight: 21, fontWeight: '700',
  },
  error: {
    color: '#B3261E', backgroundColor: '#FDECEA', borderRadius: 10,
    padding: 12, textAlign: 'right', marginTop: 12, lineHeight: 21,
  },
  loading: { margin: 28 },
  summaryStrip: {
    flexDirection: 'row-reverse', gap: 8, marginTop: 14,
    backgroundColor: '#EEF4FF', borderRadius: 14, padding: 12,
  },
  summaryCell: { flex: 1, alignItems: 'center' },
  summaryLabel: { color: '#43516A', fontSize: 12, fontWeight: '700', textAlign: 'center' },
  summaryValue: { color: '#14213D', fontSize: 16, fontWeight: '900', textAlign: 'center', marginTop: 4 },
  summaryPaid: { color: '#12805C' },
  summaryRemaining: { color: '#C0394B' },
  invoiceSearch: { marginTop: 12, flexGrow: 0 },
  invoiceFilters: { marginTop: 10 },
  tableHead: {
    flexDirection: 'row-reverse', alignItems: 'center', gap: 8,
    backgroundColor: '#F0F3F9', borderRadius: 10,
    paddingHorizontal: 10, paddingVertical: 9, marginTop: 14,
  },
  tableHeadText: { color: '#43516A', fontSize: 12, fontWeight: '900', textAlign: 'right' },
  colInvoice: { flex: 1.05, minWidth: 0 },
  colCustomer: { flex: 1.5, minWidth: 0 },
  colTotal: { flex: 1.25, minWidth: 0 },
  colStatus: { flex: 1.05, minWidth: 0, alignItems: 'flex-start' },
  saleRow: {
    borderBottomColor: '#E8ECF3', borderBottomWidth: 1,
    paddingHorizontal: 10, paddingVertical: 13,
  },
  saleRowAlt: { backgroundColor: '#F8FAFE' },
  saleMainRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8 },
  saleInvoiceNumber: { color: '#246BFD', fontSize: 14, fontWeight: '900', textAlign: 'right' },
  saleDate: { color: '#718096', fontSize: 11, fontWeight: '700', textAlign: 'right', marginTop: 3 },
  saleCustomer: { color: '#14213D', fontSize: 14, fontWeight: '800', textAlign: 'right', lineHeight: 22 },
  saleTotal: { color: '#14213D', fontSize: 15, fontWeight: '900', textAlign: 'right' },
  statusBadge: {
    fontSize: 10, fontWeight: '900', textAlign: 'center', overflow: 'hidden',
    borderRadius: 999, paddingHorizontal: 8, paddingVertical: 5,
  },
  statusPaid: { color: '#12805C', backgroundColor: '#E4F8F1' },
  statusPartial: { color: '#A85B16', backgroundColor: '#FFF3E0' },
  statusUnpaid: { color: '#B3261E', backgroundColor: '#FDECEA' },
  statusReturned: { color: '#43516A', backgroundColor: '#E8ECF3' },
  salePaidLine: {
    color: '#43516A', fontSize: 13, fontWeight: '700',
    textAlign: 'right', marginTop: 8, lineHeight: 21,
  },

  invoiceActions: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  invoiceAction: {
    backgroundColor: '#246BFD', borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 11,
  },
  whatsappAction: { backgroundColor: '#16A878' },
  pdfAction: { backgroundColor: '#7C5CFC' },
  thermalAction: { backgroundColor: '#43516A' },
  invoiceActionText: { color: '#fff', fontWeight: '800' },

  paymentRow: { flexDirection: 'row-reverse', gap: 8, marginTop: 12, alignItems: 'center', width: '100%', maxWidth: '100%' },
  paymentInput: {
    flex: 1, flexShrink: 1, minWidth: 0, borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 10,
    padding: 11, color: '#14213D', textAlign: 'right', backgroundColor: '#F6F8FC',
  },
  paymentButton: { backgroundColor: '#16A878', borderRadius: 10, paddingHorizontal: 12, paddingVertical: 12, flexShrink: 1 },
  paymentButtonText: { color: '#fff', fontWeight: '800' },
  returnButton: {
    borderColor: '#C0394B', borderWidth: 1, borderRadius: 10,
    padding: 11, marginTop: 10, alignItems: 'center',
  },
  returnButtonText: { color: '#C0394B', fontWeight: '800' },
  returnedText: { color: '#C0394B', fontWeight: '700', textAlign: 'right', marginTop: 8 },

  stickyBar: {
    flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center',
    width: '100%', maxWidth: '100%',
    backgroundColor: '#14213D', paddingHorizontal: 14, paddingVertical: 11, gap: 10,
  },
  stickyInfo: { flex: 1, flexShrink: 1, minWidth: 0 },
  stickyTotal: { color: '#FFFFFF', fontSize: 16, fontWeight: '900', textAlign: 'right', writingDirection: 'rtl' },
  stickyMeta: { color: '#C7D2E8', fontSize: 10, marginTop: 2, textAlign: 'right', writingDirection: 'rtl', flexShrink: 1 },
  stickySave: { backgroundColor: '#246BFD', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, flexShrink: 0 },
  stickySaveText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900', textAlign: 'center' },
});
