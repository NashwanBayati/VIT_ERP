import { keyboardScrollProps, useCompactKeyboard, KeyboardViewport, dismissEditingKeyboard } from '../components/KeyboardViewport';
import { lowStockWarningText, type LowStockWarning } from './lowStock';
import { invoiceReviewIssue, resolveBarcodeMatches } from './invoiceReview';
import { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator, Image, KeyboardAvoidingView, Modal, Platform, Pressable, SafeAreaView, ScrollView,
  StyleSheet, Text, TextInput, View,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useCompanySession } from '../session/CompanySession';
import { companyRepository } from '../company/repository';
import type { Permissions } from '../company/permissions';
import {
  canManageStock, canSell, salesRepository, SalesValidationError,
  type PaymentMethod, type PendingSale, type RecentSale, type SalesRole, type SavedInvoice, type StockBalance,
} from './repository';
import { masterDataRepository, type MasterRecord } from '../masterData/repository';
import { productRepository, type ProductRecord } from '../products/repository';
import { loadProductImage } from '../products/productImages';
import { matchesSearch } from '../searchText';
import { ContactPickerButton } from '../contacts/ContactPickerButton';
import { cleanPhone, isPhoneOnlyName, matchesPhoneQuery, normalizeDigits, resolveExactCustomer, validContactPhone, fillContactForm } from '../contacts/contactModel';
import { ErpMaskHeader } from '../components/ErpMask';
import { RouteHelp } from '../components/RouteHelp';
import { SetupResumeLink } from '../onboarding/FirstRunOnboarding';
import { DetailFields, RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { invoiceCommands } from '../components/recordWorkspaceModel';
import { printRecord } from '../components/recordPrint';
import { InvoiceActions } from './InvoiceActions';
import { customerDocumentName } from './invoiceDocument';
import { InvoiceCsvExport } from './InvoiceCsvExport';
import { printInvoice } from './invoicePrint';
import { confirmRecordAction } from '../components/confirmRecordAction';
import { useWorkspaceDraftGuard, requestWorkspaceNavigation } from '../components/useWorkspaceDraftGuard';
import { addBaghdadDays, baghdadDateKey, debtTiming, parseBaghdadDate } from '../finance/reporting';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal';

const numberFormat = new Intl.NumberFormat('en-US');

export function paymentMethodLabel(method?: PaymentMethod): string {
  return method === 'transfer' ? 'تحويل' : method === 'debt' ? 'لم تُستلم دفعة' : method === 'cash' ? 'نقدي' : 'غير محددة';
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

export function SalesScreen() {
  const { companyId, user } = useCompanySession();
  return <CompanySalesScreen key={JSON.stringify([companyId, user.uid])} />;
}

function CompanySalesScreen() {
  const compactKeyboard = useCompactKeyboard();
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
  const [quickCash, setQuickCash] = useState(false);
  const [showNewProduct, setShowNewProduct] = useState(false);
  const [newProductName, setNewProductName] = useState('');
  const [newProductPrice, setNewProductPrice] = useState('');
  const [newProductUnit, setNewProductUnit] = useState('قطعة');
  const [newProductBarcode, setNewProductBarcode] = useState('');
  const [addingProduct, setAddingProduct] = useState(false);
  const [picker, setPicker] = useState<'customers' | 'products' | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [customerExpanded, setCustomerExpanded] = useState(false);
  const [invoiceOptionsExpanded, setInvoiceOptionsExpanded] = useState(false);
  const [expandedLineId, setExpandedLineId] = useState('');
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [lastInvoiceExpanded, setLastInvoiceExpanded] = useState(false);
  const draftScroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const saveSaleLock = useRef(false);
  const webScannerCancel = useRef<(() => void) | null>(null);
  useEffect(() => () => { webScannerCancel.current?.(); }, [view]);
  const [pickerSearch, setPickerSearch] = useState('');
  const [lineWarehouseOverride, setLineWarehouseOverride] = useState<Record<string, string>>({});
  const [stockOverrideApproved, setStockOverrideApproved] = useState(false);
  const [nextInvoiceNumber, setNextInvoiceNumber] = useState<string | null>(null);
  const [paymentAmounts, setPaymentAmounts] = useState<Record<string, string>>({});
  const [invoiceSearch, setInvoiceSearch] = useState('');
  const [invoiceFilter, setInvoiceFilter] = useState<'all' | 'paid' | 'partial' | 'unpaid' | 'returned'>('all');
  const [stockFormVisible, setStockFormVisible] = useState(true);
  const [stockSearch, setStockSearch] = useState('');
  const [stockQuantity, setStockQuantity] = useState('');
  const [busy, setBusy] = useState<'sale' | 'stock' | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [lastInvoice, setLastInvoice] = useState<SavedInvoice | null>(null);
  const alertScope = `${companyId}:${user.uid}`;
  const [stockNotice, setStockNotice] = useState<{ scope: string; warnings: LowStockWarning[]; dismissed: boolean } | null>(null);
  const stockAlerts = stockNotice?.scope === alertScope ? stockNotice.warnings : [];
  const dismissStockAlerts = () => setStockNotice(notice => notice ? { ...notice, dismissed: true } : null);
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  const requestKey = `${companyId}:${user.uid}:${attempt}`;
  const state = loadResult?.key === requestKey ? loadResult.state : 'loading';

  useEffect(() => {
    let active = true;
    mounted.current = true;
    salesRepository().load(companyId, user.uid)
      .then((data) => {
        if (!active) return;
        setRole(data.role);
        setPermissions(data.permissions);
        setCustomers(data.customers);
        setWarehouses(data.warehouses);
        setProducts(data.products);
        setStock(data.stock);
        setSales(data.sales);
        setNextInvoiceNumber(data.nextInvoiceNumber);
        setWarehouseId((current) => current || data.warehouses[0]?.id || '');
        setStockProductId((current) => data.products.some(p=>p.id===current&&p.input.itemType!=='service') ? current : data.products.find(p=>p.input.itemType!=='service')?.id || '');
        setReportNow(new Date());
        setLoadResult({ key: requestKey, state: 'ready' });
      })
      .catch(() => {
        if (active) setLoadResult({ key: requestKey, state: 'error' });
      });
    salesRepository().processPending(companyId, user.uid)
      .then(() => salesRepository().loadPending(companyId))
      .then((loaded) => { if (active) setPending(loaded); })
      .catch(() => salesRepository().loadPending(companyId)
        .then((loaded) => { if (active) setPending(loaded); })
        .catch(() => undefined));
    companyRepository().branding(companyId)
      .then((loaded) => { if (active) setBranding(loaded); })
      .catch(() => undefined);
    return () => {
      active = false;
      mounted.current = false;
    };
  }, [companyId, user.uid, requestKey]);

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
    return balances.find((entry) => entry.quantity >= needed)?.warehouseId
      ?? balances[0]?.warehouseId ?? warehouseId;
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
    const paidValue = quickCash ? total : parseAmount(paid);
    const remaining = Number.isSafeInteger(paidValue) ? Math.max(0, total - paidValue) : total;
    return { subtotal, total, remaining, itemCount, lineDiscountTotal, allDiscounts };
  }, [products, quantities, discount, paid, linePrices, lineDiscounts, quickCash]);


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
      return matchesSearch(`${sale.invoiceNumber} ${sale.customerName} ${customerDocumentName(sale)}`, q);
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
      matchesSearch(`${product?.input.name ?? ''} ${product?.sku ?? ''} ${warehouse?.values.name ?? ''}`, stockSearch);
  }) : [];
  const stockWorkspace = useRecordWorkspace(stockRows, `${companyId}:${user.uid}:stock`);
  const selectedBalance = stockWorkspace.selected;
  const stockTab = stockFormVisible ? 'details' : selectedBalance ? stockWorkspace.tab : 'list';
  const balanceFields = (item: StockBalance) => {
    const product = products.find(record => record.id === item.productId);
    const warehouse = warehouses.find(record => record.id === item.warehouseId);
    return [{ label: 'الصنف', value: product?.input.name ?? 'منتج غير متاح' },
      { label: 'رمز المنتج', value: product?.sku ?? item.productId },
      { label: 'المخزن', value: warehouse?.values.name ?? 'مخزن غير متاح' },
      { label: 'الرصيد', value: `${numberFormat.format(item.quantity)} ${product?.input.unit ?? ''}` }];
  };
  const dateText = (date?: Date) => date ? date.toLocaleDateString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';
  const invoiceFields = (sale: RecentSale) => [
    { label: 'رقم الفاتورة', value: sale.invoiceNumber },
    { label: 'العميل', value: customerDocumentName(sale) },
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
    setCustomerId(id); setCustomerSearch(''); setCustomerPhone(''); setQuickCash(false);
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
    if (quickCash) setQuickCash(false);
  };
  const changeCustomerPhone = (value: string) => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerPhone(normalizeDigits(value)); setDuplicateCustomers([]); setDuplicateContactKey('');
    if (quickCash) setQuickCash(false);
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
      const records = await masterDataRepository().findContactRecords(companyId, 'customers', { name, phone });
      if (!mounted.current || check !== lookupGeneration.current) return;
      const active = records.filter(record => !record.incomplete && record.values.status === 'active');
      setCustomers(current => [...current.filter(record => !active.some(item => item.id === record.id)), ...active]);
      setSuccess(active.length ? `تم العثور على ${active.length} عميل نشط مطابق.` : 'لا يوجد عميل نشط مطابق في سجلات الشركة.');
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
  // Keep a selected line mounted while its numeric field is temporarily empty.
  const invoiceLines = products.filter(product => Object.prototype.hasOwnProperty.call(quantities, product.id));
  const warehouseNames = [...new Set(invoiceLines.filter(p => p.input.itemType !== 'service')
    .map(p => warehouses.find(w => w.id === chosenWarehouseFor(p))?.values.name?.trim()).filter(Boolean))];
  const warehouseSummary = warehouseNames.length > 1 ? 'مخازن متعددة' : warehouseNames[0] ??
    (warehouses.length === 1 ? warehouses[0].values.name : warehouses.length ? 'تلقائي حسب المخزون' : 'لا يوجد مخزن');
  const customerSummary = selectedCustomer?.values.name || (typedCustomerName ? typedCustomerName + ' (غير محفوظ)' : 'بدون عميل مسجل');
  const unitCount = invoiceLines.reduce((sum, p) => sum + (Number.isSafeInteger(parseAmount(quantities[p.id] ?? '')) ? parseAmount(quantities[p.id] ?? '') : 0), 0);
  const checkoutIssue = invoiceReviewIssue({
    lines: invoiceLines.map(p => ({ quantity: parseAmount(quantities[p.id] ?? ''), unitPrice: linePriceOf(p), discount: lineDiscountOf(p) })),
    invoiceDiscount: parseAmount(discount), paid: quickCash ? totals.total : parseAmount(paid),
    paymentMethod: quickCash ? 'cash' : paymentMethod,
    paymentEntered: quickCash || paymentMethod === 'debt' || !!paid.trim(),
    hasCustomer: !!selectedCustomer || !!typedCustomerName,
  }) || (!parseInvoiceDate(invoiceDate) ? 'راجع تاريخ الفاتورة في التفاصيل الاختيارية.' : null)
    || (!quickCash && !selectedCustomer && typedCustomerPhone && !typedCustomerName ? 'اختر العميل أو أدخل اسمه، وليس الرقم فقط.' : null);

  const shortages = invoiceLines
    .filter((product) => product.input.itemType !== 'service')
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
  const saveBlockedByStock = shortages.length > 0 && !(isOwnerOrAdmin && stockOverrideApproved);
  const removeProductLine = (id: string) => {
    setQuantities(current => { const next = {...current}; delete next[id]; return next; });
    setLinePrices(current => { const next = {...current}; delete next[id]; return next; });
    setLineDiscounts(current => { const next = {...current}; delete next[id]; return next; });
    setLineWarehouseOverride(current => { const next = {...current}; delete next[id]; return next; });
    setExpandedLineId(current => current === id ? '' : current);
    setStockOverrideApproved(false);
  };
  const addProductLine = (productId: string) => {
    setStockOverrideApproved(false);
    setQuantities((current) => ({
      ...current,
      [productId]: String((parseAmount(current[productId] ?? '') || 0) + 1),
    }));
  };
  const pickerCustomers = customers.filter((c) => {
    const q = pickerSearch.trim().toLowerCase();
    return !q || (isPhoneOnlyName(q) && matchesPhoneQuery(c.values.phoneNumber, q)) || matchesSearch(`${c.values.name ?? ''} ${c.values.phoneNumber ?? ''} ${c.id}`, q);
  });
  const pickerProducts = products.filter((product) => {
    const q = pickerSearch.trim().toLowerCase();
    return !q || matchesSearch(`${product.input.name} ${product.sku} ${product.input.barcode}`, q);
  });

  const refresh = () => setAttempt((value) => value + 1);


  const clearInvoice = () => {
    setQuantities({});
    setLinePrices({});
    setLineDiscounts({});
    setDiscount('');
    setPaid('');
    setPaymentMethod('cash');
    setInvoiceNote('');
    setQuickCash(false);
    setDueDays(0);
    setProductSearch('');
    setCustomerSearch(''); setCustomerPhone(''); setDuplicateCustomers([]); setDuplicateContactKey('');
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerId('');
    setInvoiceDate(todayText());
    setMessage(null);
    setStockOverrideApproved(false); setLineWarehouseOverride({});
    setCheckoutOpen(false); setCustomerExpanded(false); setInvoiceOptionsExpanded(false); setExpandedLineId(''); setShowNewProduct(false);
  };

  const invoiceDirty = invoiceLines.length > 0 || !!customerId || !!customerSearch.trim() || !!customerPhone.trim() ||
    !!discount.trim() || !!paid.trim() || !!invoiceNote.trim() || dueDays > 0 || quickCash ||
    invoiceDate !== todayText() || paymentMethod !== 'cash' || showNewProduct;
  const stockDirty = !!stockQuantity.trim();
  const paymentDirty = Object.values(paymentAmounts).some(value => !!value.trim());
  useWorkspaceDraftGuard(view === 'new' ? invoiceDirty : view === 'stock' ? stockDirty : paymentDirty,
    busy !== null || addingCustomer || addingProduct, () => {
      if (view === 'new') { clearInvoice(); setShowNewProduct(false); setNewProductName(''); setNewProductPrice(''); setNewProductBarcode(''); }
      else if (view === 'stock') setStockQuantity('');
      else setPaymentAmounts({});
    });

  // Quick cash sale: no customer, paid in full in cash, amount follows total.
  const clearCustomerForCash = () => {
    lookupGeneration.current += 1; setCustomerLookupBusy(false);
    setCustomerId(''); setCustomerSearch(''); setCustomerPhone('');
    setDuplicateCustomers([]); setDuplicateContactKey(''); setMessage(null);
  };
  const toggleQuickCash = () => {
    const change = () => {
      if (!quickCash) { clearCustomerForCash(); setPaymentMethod('cash'); }
      setQuickCash(!quickCash);
    };
    if (!quickCash && (customerId || customerSearch.trim() || customerPhone.trim())) {
      confirmRecordAction('بيع نقدي بدون عميل', 'سيتم إلغاء بيانات العميل المختار غير المحفوظة في الفاتورة.', change);
    } else change();
  };
  const selectCashCustomer = () => {
    const change = () => { clearCustomerForCash(); setQuickCash(false); };
    if (customerId || customerSearch.trim() || customerPhone.trim()) {
      confirmRecordAction('بدون عميل مسجل', 'سيتم إلغاء بيانات العميل المختار للفاتورة.', change);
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

  const handleScannedBarcode = (value: string) => {
    const matches = resolveBarcodeMatches(products, value);
    if (matches.length === 1) {
      const product = matches[0];
      addProductLine(product.id);
      setProductSearch('');
      setMessage(null);
      setSuccess(`تم مسح «${product.input.name}» وإضافته للفاتورة.`);
    } else if (matches.length > 1) {
      setProductSearch(value);
      setMessage('هذا الباركود موجود في أكثر من صنف. اختر المنتج الصحيح من النتائج.');
    } else {
      setProductSearch(value);
      setNewProductBarcode(value);
      setShowNewProduct(true);
      setMessage('لم يُعثر على منتج بهذا الباركود. أكمل بيانات المنتج الجديد لحفظه بهذا الباركود.');
    }
  };

  const scanBarcode = async () => {
    if (busy !== null || webScannerCancel.current) return;
    dismissEditingKeyboard();
    if (Platform.OS !== 'web') {
      setScannerOpen(true);
      return;
    }
    const detectorCtor = (globalThis as Record<string, unknown>).BarcodeDetector as
      (new () => { detect: (source: unknown) => Promise<{ rawValue?: string }[]> }) | undefined;
    if (!detectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setScannerOpen(true);
      return;
    }
    let stream: MediaStream | null = null;
    let cancelled = false;
    const video = document.createElement('video');
    const cancelButton = document.createElement('button');
    video.setAttribute('playsinline', 'true');
    video.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;object-fit:cover;z-index:9999;background:#000';
    cancelButton.textContent = 'إغلاق الكاميرا ×';
    cancelButton.style.cssText = 'position:fixed;top:24px;right:24px;z-index:10000;padding:16px;border:0;border-radius:12px;background:#fff;color:#17344f;font-size:16px;font-weight:bold';
    const cancel = () => {
      cancelled = true;
      stream?.getTracks().forEach(track => track.stop());
      video.remove(); cancelButton.remove();
    };
    webScannerCancel.current = cancel;
    cancelButton.onclick = cancel;
    document.body.append(video, cancelButton);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (cancelled) return;
      video.srcObject = stream;
      await video.play();
      const detector = new detectorCtor();
      const deadline = Date.now() + 30000;
      while (!cancelled && Date.now() < deadline) {
        const codes = await detector.detect(video);
        if (cancelled) return;
        const value = codes[0]?.rawValue?.trim();
        if (value) {
          handleScannedBarcode(value);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 350));
      }
      if (!cancelled) setMessage('انتهت مهلة مسح الباركود. حاول مجدداً أو اكتب الرمز في البحث.');
    } catch {
      if (!cancelled) setMessage('تعذر فتح الكاميرا. اكتب الباركود في خانة البحث.');
    } finally {
      cancel();
      if (webScannerCancel.current === cancel) webScannerCancel.current = null;
    }
  };

  const mayReview = state === 'ready' && canSell(role, permissions) && !busy && !addingCustomer && !addingProduct &&
    totals.itemCount > 0 && !!warehouseId && !saveBlockedByStock;
  const openPaymentReview = () => {
    if (!mayReview) return;
    dismissEditingKeyboard();
    setMessage(null);
    setCheckoutOpen(true);
  };
  const editPaymentCustomer = () => {
    if (busy) return;
    dismissEditingKeyboard();
    setCheckoutOpen(false); setCustomerExpanded(true);
    requestAnimationFrame(() => draftScroll.current?.scrollTo({y:0,animated:true}));
  };
  const closePaymentReview = () => {
    if (busy) return;
    dismissEditingKeyboard();
    setCheckoutOpen(false);
  };

  const saveSale = async () => {
    if (saveSaleLock.current || !checkoutOpen || checkoutIssue || !mayReview) return;
    saveSaleLock.current = true;
    dismissEditingKeyboard();
    setBusy('sale');
    setMessage(null);
    setSuccess(null);
    try {
      const parsedInvoiceDate = parseInvoiceDate(invoiceDate);
      if (!parsedInvoiceDate) {
        setMessage('أدخل تاريخ الفاتورة بصيغة سنة-شهر-يوم، مثال: 2026-12-25.');
        return;
      }
      // A typed name with no chosen customer becomes a new customer
      // automatically, so the remaining amount lands on their debts.
      let effectiveCustomerId = quickCash ? '' : customerId;
      let effectiveCustomerName = quickCash
        ? 'زبون نقدي'
        : customers.find((c) => c.id === customerId)?.values.name;
      if (!quickCash && !effectiveCustomerId && (typedCustomerName || typedCustomerPhone)) {
        const customer = await addTypedCustomer();
        effectiveCustomerId = customer.id; effectiveCustomerName = customer.name;
        chooseCustomer(effectiveCustomerId);
      }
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
        paidAmount: quickCash ? totals.total : parseAmount(paid),
        allowStockOverride: isOwnerOrAdmin && stockOverrideApproved,
        // Due date counts from the invoice date the user picked.
        dueDate: dueDays > 0 && totals.remaining > 0
          ? addBaghdadDays(parsedInvoiceDate, dueDays)
          : undefined,
        invoiceDate: parsedInvoiceDate,
        paymentMethod: quickCash ? 'cash' : paymentMethod,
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
      setQuickCash(false); setCustomerSearch(''); setCustomerPhone('');
      setDuplicateCustomers([]); setDuplicateContactKey('');
      setDueDays(0);
      setInvoiceDate(todayText());
      setStockOverrideApproved(false);
      setLineWarehouseOverride({});
      setLastInvoice(result); setLastInvoiceExpanded(false);
      setCheckoutOpen(false); setCustomerExpanded(false); setInvoiceOptionsExpanded(false);
      setExpandedLineId(''); setCustomerId(''); setShowNewProduct(false); setProductSearch('');
      // A queued draft hasn't deducted stock; only a posted transaction may warn.
      setStockNotice({
        scope: alertScope,
        warnings: result.queuedOffline || result.status !== 'posted' ? [] : result.lowStockWarnings ?? [],
        dismissed: false,
      });
      setSuccess(result.queuedOffline
        ? `بدون إنترنت: حُفظت الفاتورة بالجهاز برقم مؤقت ${result.invoiceNumber} ` +
          'وستُرحَّل إلى Firebase برقم نهائي وخصم مخزون عند عودة النت.'
        : `تم حفظ الفاتورة ${result.invoiceNumber} في قاعدة البيانات بمبلغ ${numberFormat.format(result.total)} د.ع` +
        (result.remainingAmount > 0
          ? `، والباقي ${numberFormat.format(result.remainingAmount)} د.ع أُضيف ديناً على ${customerDocumentName(result)} تلقائياً.`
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
      saveSaleLock.current = false;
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
      setStockQuantity('');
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
          { key: 'edit', disabled: !saleCommands.edit },
          { key: 'return', disabled: !saleCommands.return,
            onPress: () => { if (!selectedSale) return; const sale = selectedSale;
              confirmRecordAction(`إرجاع الفاتورة ${sale.invoiceNumber}`,
                `سيُعاد المخزون وتصبح الفاتورة مرتجعة؛ لن تُحذف من السجل.${sale.paidAmount > 0 ? ' هذا الإجراء لا يسجل ردّ المبلغ المدفوع؛ تحقق من التسوية المالية أولاً.' : ''}`,
                () => void returnInvoice(sale));
            } },
          { key: 'print', disabled: !saleCommands.print, onPress: () => {
            if (selectedSale) void printInvoice(selectedSale, 'a4', branding).catch((error: unknown) => setMessage(error instanceof Error && /[\u0600-\u06ff]/u.test(error.message) ? error.message : 'تعذر تجهيز الفاتورة للطباعة.'));
          } },
        ]} /> : view === 'new' ? <View style={styles.fastHeader}>
          <View style={styles.cartLineInfo}><Text style={styles.fastTitle}>فاتورة بيع جديدة</Text>
          {!compactKeyboard && !!nextInvoiceNumber && <Text style={styles.fastCaption}>الرقم المتوقع: {nextInvoiceNumber}</Text>}</View>
          {!compactKeyboard && <Pressable accessibilityRole="button" onPress={() => requestWorkspaceNavigation(() => router.push('/sales?view=invoices'))}
            style={styles.fastHeaderButton}><Text style={styles.fastHeaderButtonText}>الفواتير</Text></Pressable>}
          {!compactKeyboard && invoiceDirty && <Pressable accessibilityRole="button" accessibilityLabel="إفراغ المسودة"
            disabled={busy !== null} onPress={() => confirmRecordAction('إفراغ المسودة', 'ستُمسح بيانات الفاتورة غير المحفوظة فقط.', clearInvoice)}
            style={styles.fastHeaderButton}><Text style={styles.fastHeaderButtonText}>إفراغ</Text></Pressable>}
          {compactKeyboard && <Pressable accessibilityRole="button" onPress={dismissEditingKeyboard} style={styles.fastHeaderButton}>
            <Text style={styles.fastHeaderButtonText}>تم</Text></Pressable>}
        </View> : view === 'stock' ? <ErpMaskHeader title="أرصدة المخزون" selectedLabel={selectedBalance ? balanceFields(selectedBalance)[0].value : undefined} actions={[
          { key: 'new', label: 'إدخال كمية', disabled: state !== 'ready' || !canManageStock(role, permissions) || busy !== null,
            onPress: () => { setStockFormVisible(true); stockWorkspace.clear(); } },
          { key: 'view', disabled: !selectedBalance || stockFormVisible, onPress: () => stockWorkspace.open() },
          { key: 'print', disabled: !selectedBalance || stockFormVisible,
            onPress: () => { if (selectedBalance) void printRecord('رصيد المخزون', balanceFields(selectedBalance)); } },
        ]} /> : <ErpMaskHeader title="المبيعات" actions={[
          { key: 'new', label: 'فاتورة جديدة', disabled: state !== 'ready' || !canSell(role, permissions), onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=new')) },
          { key: 'view', label: 'قائمة الفواتير', onPress: () => requestWorkspaceNavigation(() => router.push('/sales?view=invoices')) },
        ]} />}
      </View>
      <ScrollView ref={draftScroll} key={`${view}:${view === 'stock' ? stockTab : view === 'invoices' ? invoiceTab : 'form'}`} contentContainerStyle={styles.content} {...keyboardScrollProps}>
        {view !== 'new' && <Text style={styles.intro}>
          {view === 'invoices'
            ? 'الفواتير المحفوظة ودفعاتها وإرجاعها، كلها هنا بعيداً عن شاشة الفاتورة.'
            : view === 'stock'
            ? 'أدخل كمية افتتاحية أو بضاعة مستلمة، وراجع أرصدة المخزون.'
            : 'اختر القسم الذي تريد العمل فيه.'}
        </Text>}

        {success && <Text accessibilityRole="alert" style={styles.success}>{success}</Text>}
        {view === 'new' && stockAlerts.length ? (
          <View style={styles.stockWarning}>
            <Text accessibilityRole="alert" style={styles.stockWarningTitle}>⚠️ تنبيه المخزون بعد حفظ الفاتورة</Text>
            {stockAlerts.map(alert => <Text key={alert.productId} style={styles.stockWarningText}>
              {lowStockWarningText(alert, warehouses.find(w => w.id === alert.warehouseId)?.values.name ?? '')}
            </Text>)}
          </View>
        ) : null}
        {view === 'new' && lastInvoice && <View>
          <Pressable accessibilityRole="button" accessibilityState={{expanded:lastInvoiceExpanded}}
            onPress={()=>setLastInvoiceExpanded(current=>!current)} style={styles.cartOptionRow}>
            <View style={styles.cartLineInfo}><Text style={styles.cartLineName}>آخر فاتورة: {lastInvoice.invoiceNumber}</Text>
              <Text style={styles.detail}>طباعة أو مشاركة الفاتورة المحفوظة</Text></View>
            <Text style={styles.cartSmallText}>{lastInvoiceExpanded?'إخفاء':'فتح'}</Text>
          </Pressable>
          {lastInvoiceExpanded && <InvoiceActions invoice={lastInvoice} branding={branding} />}
        </View>}
        {message && <Text accessibilityRole="alert" style={styles.error}>{message}</Text>}
        {state === 'loading' && <ActivityIndicator style={styles.loading} color="#246BFD" size="large" />}
        {state === 'error' && (
          <View style={styles.card}>
            <Text style={styles.error}>تعذر تحميل بيانات المبيعات. تحقق من الاتصال أو الصلاحيات.</Text>
            <ActionButton label="إعادة المحاولة" secondary onPress={refresh} />
          </View>
        )}

        {state === 'ready' && view === 'hub' && (
          <>
            {[
              { icon: '🧾', label: 'فاتورة بيع جديدة', caption: 'بيع وخصم مخزون تلقائياً', href: '/sales?view=new' },
              { icon: '🗂️', label: 'الفواتير الأخيرة والدفعات', caption: `${numberFormat.format(sales.length)} فاتورة محفوظة`, href: '/sales?view=invoices' },
              { icon: '📥', label: 'إدخال كمية مخزون', caption: 'كمية افتتاحية أو بضاعة مستلمة', href: '/sales?view=stock' },
            ].map((entry) => (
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

        {state === 'ready' && view !== 'hub' && (
          <>
            {view === 'new' && warehouses.length === 0 && products.length > 0 && (
              <Text style={styles.notice}>
                المنتج موجود، لكن لا يوجد مخزن مسجل بعد. أضف مخزناً واحداً من إدارة النشاط في الرئيسية حتى تُحفظ الفاتورة ويُخصم المخزون منه.
              </Text>
            )}
            {view === 'new' && warehouses.length > 0 && products.length === 0 && (
              <Text style={styles.notice}>
                المخزن موجود، لكن لا يوجد منتج بعد. أضف منتجاً واحداً على الأقل أو أنشئه من خانة «منتج جديد» هنا.
              </Text>
            )}
            {view === 'new' && warehouses.length === 0 && products.length === 0 && (
              <Text style={styles.notice}>
                قبل إنشاء فاتورة، أضف مخزناً ومنتجاً واحداً على الأقل من إدارة النشاط في الرئيسية.
              </Text>
            )}
            {view === 'new' && !canSell(role, permissions) && (
              <Text style={styles.notice}>صلاحيتك الحالية لا تتيح إنشاء فواتير البيع.</Text>
            )}

            {view === 'new' && (
            <View style={styles.invoiceDraft} pointerEvents={busy !== null || addingCustomer || addingProduct ? 'none' : 'auto'}>
              <SetupResumeLink />
              <View style={styles.invoiceContext}>
                <View style={styles.contextCell}><Text style={styles.contextLabel}>المخزن</Text>
                  <Text style={styles.contextValue} numberOfLines={2}>{warehouseSummary}</Text></View>
                <Pressable accessibilityRole="button" accessibilityLabel="اختيار العميل" accessibilityState={{expanded:customerExpanded}}
                  onPress={() => setCustomerExpanded(current => !current)} style={[styles.contextCell,styles.contextCustomer]}>
                  <Text style={styles.contextLabel}>العميل · تغيير</Text><Text style={styles.contextValue} numberOfLines={2}>{customerSummary}</Text>
                </Pressable>
              </View>
              {customerExpanded && <View style={styles.cartPanel}>
              <Text style={styles.label}>اسم العميل</Text>
              {selectedCustomer ? (
                <View style={styles.selectedRow}>
                  <View style={styles.productInfo}>
                    <Text style={styles.productName}>👤 {selectedCustomer.values.name}</Text>
                    <Text style={styles.detail}>
                      {selectedCustomer.values.phoneNumber || 'بدون هاتف'} · ID: {selectedCustomer.id}
                    </Text>
                  </View>
                  <Pressable accessibilityRole="button" accessibilityLabel="إلغاء اختيار العميل"
                    onPress={clearCustomerForCash} style={styles.clearSearch}>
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
                  {(typedCustomerName || typedCustomerPhone) && <ActionButton label={customerLookupBusy ? 'جارٍ البحث في الشركة...' : 'بحث في جميع العملاء بالاسم أو الرقم'}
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
                      onPress={() => void addCustomerAndContinue(true)} />
                  </>}
                  {typedCustomerPhone && !typedCustomerName && <Text style={styles.detail}>
                    ابحث عن الرقم واختر العميل الموجود، أو أدخل اسماً لإنشاء عميل جديد. لن يُستخدم الرقم اسماً للعميل.
                  </Text>}
                  {typedCustomerName && !(duplicateCustomers.length > 0 && duplicateContactKey === contactDraftKey) && <>
                    <Text style={styles.detail}>يمكن اختيار عميل موجود أو إضافة الاسم والرقم بعد التأكد من عدم وجود تطابق.</Text>
                    <ActionButton label={addingCustomer ? 'جارٍ التحقق...' : `اختيار أو إضافة «${typedCustomerName}»`}
                      disabled={addingCustomer || busy !== null || !canSell(role, permissions)} onPress={() => void addCustomerAndContinue()} />
                  </>}
                  <View style={styles.scanRow}>
                    <ActionButton label="👥 كل العملاء" secondary onPress={() => { setPickerSearch(''); setPicker('customers'); }} />
                    <Chip label="بدون عميل مسجل" active={!customerId && !quickCash && !customerSearch.trim() && !customerPhone.trim()}
                      onPress={selectCashCustomer} />
                    <Chip label="دفع نقدي كامل بدون عميل" active={quickCash} onPress={toggleQuickCash} />
                  </View>
                </>
              )}


                <ActionButton label="تم" secondary onPress={() => {dismissEditingKeyboard();setCustomerExpanded(false);}} />
              </View>}
              <View style={styles.cartPanel}>
              <Text style={styles.label}>المنتجات والخدمات</Text>
              <View style={styles.searchRow}>
                <TextInput editable={busy === null}
                  accessibilityLabel="بحث عن منتج"
                  value={productSearch}
                  onChangeText={setProductSearch}
                  onSubmitEditing={() => {
                    const exact = resolveBarcodeMatches(products, productSearch);
                    if (exact.length === 1) handleScannedBarcode(productSearch);
                    else if (exact.length === 0 && productMatches.length === 1) {
                      addProductLine(productMatches[0].id); setProductSearch('');
                    }
                  }}
                  placeholder="بحث بالاسم أو الباركود"
                  placeholderTextColor="#718096"
                  style={styles.input}
                />
                <Pressable accessibilityRole="button" accessibilityLabel="مسح باركود بالكاميرا" disabled={busy !== null}
                  onPress={() => void scanBarcode()} style={styles.barcodeButton}><Text style={styles.barcodeText}>▥</Text><Text style={styles.barcodeCaption}>مسح</Text></Pressable>
                {productSearch.length > 0 && (
                  <Pressable accessibilityRole="button" accessibilityLabel="مسح البحث"
                    onPress={() => setProductSearch('')} style={styles.clearSearch}>
                    <Text style={styles.clearSearchText}>×</Text>
                  </Pressable>
                )}
              </View>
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
                  لا يوجد منتج مطابق. أضفه كمنتج جديد من نفس الشاشة أو جرّب «كل المنتجات».
                </Text>
              )}
              <View style={styles.scanRow}>
                <ActionButton label="📦 كل المنتجات" secondary
                  onPress={() => { setPickerSearch(''); setPicker('products'); }} />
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
                    label={addingProduct ? 'جارٍ إضافة المنتج...' : 'حفظ المنتج وإضافته للفاتورة'}
                    disabled={addingProduct} onPress={() => void addNewProduct()} />
                </View>
              )}


              </View>
              <Text style={styles.invoiceSectionTitle}>الأصناف المختارة ({invoiceLines.length})</Text>
              {invoiceLines.length === 0 ? <View style={styles.cartEmpty}>
                <Text style={styles.cartEmptyTitle}>ابدأ بإضافة صنف</Text>
                <Text style={styles.detail}>امسح الباركود أو ابحث بالاسم. يظهر الإجمالي هنا مباشرة.</Text>
              </View> : invoiceLines.map(product => (
                <View key={product.id} style={styles.cartLine}>
                  <View style={styles.cartLineTop}>
                    <ProductThumb companyId={companyId} product={product} />
                    <View style={styles.cartLineInfo}>
                      <Text style={styles.cartLineName}>{product.input.name}</Text>
                      <Text style={styles.detail}>{numberFormat.format(linePriceOf(product) || 0)} د.ع للوحدة</Text>
                      {product.input.itemType !== 'service' && <Text style={styles.detail}>
                        المخزن: {warehouses.find(w => w.id === chosenWarehouseFor(product))?.values.name || 'غير محدد'}
                      </Text>}
                    </View>
                    <View style={styles.cartLineTotalBox}>
                      <Text style={styles.cartLineTotal}>{numberFormat.format(Math.max(0,
                        (linePriceOf(product) || 0) * (parseAmount(quantities[product.id] ?? '') || 0) - (lineDiscountOf(product) || 0)))} د.ع</Text>
                      <View style={styles.stepper}>
                        <Pressable accessibilityRole="button" accessibilityLabel={`إنقاص كمية ${product.input.name}`}
                          onPress={() => {const current = parseAmount(quantities[product.id] ?? ''); if (current <= 1) removeProductLine(product.id);
                            else { setQuantities(previous => ({...previous, [product.id]: String(current - 1)})); setStockOverrideApproved(false); }}}
                          style={styles.cartStepButton}><Text style={styles.cartStepText}>−</Text></Pressable>
                        <TextInput editable={busy === null} accessibilityLabel={`كمية ${product.input.name}`}
                          value={quantities[product.id] ?? ''} keyboardType="number-pad" placeholder="0" placeholderTextColor="#718096"
                          onChangeText={text => {setQuantities(current => ({...current,[product.id]:text}));setStockOverrideApproved(false);}}
                          style={styles.cartQuantityInput} />
                        <Pressable accessibilityRole="button" accessibilityLabel={`زيادة كمية ${product.input.name}`}
                          onPress={() => addProductLine(product.id)} style={styles.cartStepButton}><Text style={styles.cartStepText}>+</Text></Pressable>
                      </View>
                    </View>
                  </View>
                  <View style={styles.cartLineActions}>
                    <Pressable accessibilityRole="button" accessibilityState={{expanded:expandedLineId===product.id}}
                      onPress={() => {setExpandedLineId(current => current === product.id ? '' : product.id);}}
                      style={styles.cartSmallAction}><Text style={styles.cartSmallText}>{expandedLineId===product.id?'إخفاء التفاصيل':'تعديل السعر أو المخزن'}</Text></Pressable>
                    <Pressable accessibilityRole="button" accessibilityLabel={`حذف ${product.input.name} من الفاتورة`}
                      style={styles.cartSmallAction} onPress={() => removeProductLine(product.id)}><Text style={styles.cartDeleteText}>حذف الصنف</Text></Pressable>
                  </View>
                  {expandedLineId === product.id && <View style={styles.cartLineDetails}>
                    <Text style={styles.label}>سعر الوحدة (لهذه الفاتورة فقط)</Text>
                    <TextInput editable={busy === null} accessibilityLabel={`سعر سطر ${product.input.name}`}
                      value={linePrices[product.id] ?? product.input.salePrice}
                      onChangeText={text => setLinePrices(current => ({...current,[product.id]:text}))}
                      keyboardType="number-pad" placeholder="سعر السطر" placeholderTextColor="#718096" style={styles.input}/>
                    <Text style={styles.label}>خصم السطر (اختياري)</Text>
                    <TextInput editable={busy === null} accessibilityLabel={`خصم سطر ${product.input.name}`}
                      value={lineDiscounts[product.id] ?? ''} onChangeText={text => setLineDiscounts(current => ({...current,[product.id]:text}))}
                      keyboardType="number-pad" placeholder="خصم السطر" placeholderTextColor="#718096" style={styles.input}/>
                    <Text style={styles.detail}>{stockSummary(product)}</Text>
                    {product.input.itemType !== 'service' && warehouses.length > 1 && <View style={styles.chips}>
                      {stockByWarehouse(product.id).map(entry => <Chip key={entry.warehouseId}
                        label={`${entry.warehouseName} (${numberFormat.format(entry.quantity)})`}
                        active={chosenWarehouseFor(product)===entry.warehouseId}
                        onPress={() => {setLineWarehouseOverride(current=>({...current,[product.id]:entry.warehouseId}));setStockOverrideApproved(false);}}/>)}
                    </View>}
                  </View>}
                </View>
              ))}

              <Pressable accessibilityRole="button" accessibilityState={{expanded:invoiceOptionsExpanded}}
                onPress={() => setInvoiceOptionsExpanded(current=>!current)} style={styles.cartOptionRow}>
                <View style={styles.cartLineInfo}><Text style={styles.cartLineName}>تفاصيل اختيارية</Text>
                <Text style={styles.detail}>خصم، تاريخ، ملاحظة</Text></View>
                <Text style={styles.cartSmallText}>{invoiceOptionsExpanded?'إخفاء':'فتح'}</Text>
              </Pressable>
              {invoiceOptionsExpanded && <View style={styles.cartPanel}>
                <RouteHelp />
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
              <Text style={styles.label}>ملاحظة على الفاتورة (اختياري)</Text>
              <TextInput editable={busy === null}
                accessibilityLabel="ملاحظة الفاتورة"
                value={invoiceNote}
                onChangeText={setInvoiceNote}
                placeholder="مثال: توصيل غداً"
                placeholderTextColor="#718096"
                style={styles.input}
              />


              </View>}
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


              {!!compactKeyboard && <ActionButton label="مراجعة الدفع" disabled={!mayReview} onPress={openPaymentReview}/>}
            </View>
            )}

            {view === 'stock' && (
            <>
            <RecordTabs busy={busy !== null} tab={stockTab} count={stockRows.length}
              detailsEnabled={stockFormVisible || !!selectedBalance} detailsLabel={stockFormVisible ? 'إدخال كمية' : 'تفاصيل الرصيد'}
              onList={() => { const showList = () => { setStockQuantity(''); setStockFormVisible(false); stockWorkspace.list(); };
                if (stockDirty) confirmRecordAction('ترك إدخال المخزون', 'سيُمسح حقل الكمية غير المحفوظ.', showList); else showList(); }}
              onDetails={() => { if (selectedBalance) stockWorkspace.open(); }} />
            {stockFormVisible && <View style={styles.card}>
              <Text style={styles.cardTitle}>إدخال كمية مخزون</Text>
              <Text style={styles.detail}>
                استخدمها للكمية الافتتاحية أو عند استلام بضاعة، وستُسجل كحركة مخزون في المخزن المختار.
              </Text>
              <Text style={styles.label}>المخزن</Text>
              <View style={styles.chips}>
                {warehouses.map((warehouse) => (
                  <Chip key={warehouse.id} label={warehouse.values.name ?? ''}
                    active={warehouseId === warehouse.id}
                    onPress={() => setWarehouseId(warehouse.id)} />
                ))}
              </View>
              {!canManageStock(role, permissions) && (
                <Text style={styles.notice}>صلاحيتك الحالية لا تتيح إدخال المخزون.</Text>
              )}
              <Text style={styles.label}>المنتج</Text>
              <View style={styles.chips}>
                {products.filter((product) => product.input.itemType !== 'service').map((product) => (
                  <Chip
                    key={product.id}
                    label={`📦 ${product.input.name} · SKU ${product.sku} · ${product.input.unit}`}
                    active={stockProductId === product.id}
                    onPress={() => setStockProductId(product.id)}
                  />
                ))}
              </View>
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
                disabled={busy !== null || !canManageStock(role, permissions) || !warehouseId || !stockProductId}
                onPress={() => void saveStock()}
              />
            </View>}
            {stockTab === 'list' && <>
              <TextInput value={stockSearch} onChangeText={value => { setStockSearch(value); stockWorkspace.clear(); }}
                placeholder="ابحث عن صنف أو مخزن" style={styles.input} accessibilityLabel="بحث في أرصدة المخزون" />
              <RecordTable disabled={busy !== null} selectedId={selectedBalance?.id} onSelect={stockWorkspace.select}
                columns={[{ label: 'الصنف', flex: 1.4 }, { label: 'المخزن' }, { label: 'الرصيد' }]}
                rows={stockRows.map(item => {
                  const fields = balanceFields(item);
                  return { id: item.id, label: fields[0].value,
                    cells: [{ value: fields[0].value, secondary: fields[1].value }, { value: fields[2].value }, { value: fields[3].value }] };
                })} />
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
                      {entry.tempNumber} — {entry.customerName} — {numberFormat.format(entry.total)} د.ع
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
                  <Text style={styles.summaryLabel}>إجمالي المبيعات</Text>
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
                placeholder="🔎 ابحث عن فاتورة أو زبون..."
                placeholderTextColor="#718096"
                style={[styles.input, styles.invoiceSearch]}
              />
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

              <InvoiceCsvExport companyId={companyId} disabled={busy !== null} />

              <RecordTable disabled={busy !== null} selectedId={selectedSale?.id} onSelect={invoiceWorkspace.select}
                columns={[{ label: 'الفاتورة', flex: 1.35 }, { label: 'العميل', flex: 1.2 }, { label: 'المبلغ' }, { label: 'الحالة', flex: 0.9 }]}
                rows={scopedSales.map(sale => {
                  const status = saleStatus(sale);
                  return { id: sale.id, label: `فاتورة ${sale.invoiceNumber} — ${customerDocumentName(sale)}`,
                    cells: [
                      { value: sale.invoiceNumber, secondary: dateText(sale.invoiceDate ?? sale.createdAt) },
                      { value: customerDocumentName(sale) },
                      { value: numberFormat.format(sale.total), secondary: 'د.ع' },
                      { value: status.label.replace(/^[^\p{L}]+/u, ''), tone: status.key === 'paid' ? 'good'
                        : (status.key === 'returned' || status.key === 'cancelled' || status.key === 'draft') ? 'neutral' : 'warning' },
                    ] };
                })} />
              {selectedSale && <SelectedRecord title={selectedSale.invoiceNumber} subtitle={customerDocumentName(selectedSale)}
                index={invoiceWorkspace.index} total={scopedSales.length} onMove={invoiceWorkspace.move} busy={busy !== null} />}
              </>}
              {invoiceTab === 'details' && selectedSale && <>
                <SelectedRecord title={selectedSale.invoiceNumber} subtitle={customerDocumentName(selectedSale)}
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

      {!compactKeyboard && state === 'ready' && view === 'new' && totals.itemCount > 0 && (
        <View style={styles.stickyBar}>
          <View style={styles.stickyInfo}>
            <Text style={styles.stickyTotal}>{numberFormat.format(totals.total)} د.ع</Text>
            <Text style={styles.stickyMeta}>
              {numberFormat.format(totals.itemCount)} صنف · {numberFormat.format(unitCount)} قطعة/وحدة
            </Text>
          </View>
          <Pressable accessibilityRole="button"
            disabled={!mayReview}
            onPress={openPaymentReview} style={[styles.stickySave, !mayReview && styles.disabled]}>
            <Text style={styles.stickySaveText}>مراجعة الدفع</Text>
          </Pressable>
        </View>
      )}

      {scannerOpen && <BarcodeScannerModal
        visible onClose={() => setScannerOpen(false)}
        onScanned={value => { setScannerOpen(false); handleScannedBarcode(value); }}
      />}

      <Modal visible={checkoutOpen && view === 'new'} transparent animationType="slide" onRequestClose={closePaymentReview}>
        <KeyboardViewport>
          <KeyboardAvoidingView enabled={Platform.OS === 'ios'} behavior="padding" style={styles.checkoutOverlay}>
            <Pressable style={styles.sheetBackdrop} accessibilityRole="button" accessibilityLabel="رجوع للفاتورة" onPress={closePaymentReview} disabled={!!busy}/>
            <View style={styles.checkoutSheet} accessibilityViewIsModal>
              <View style={styles.sheetHandle}/>
              <View style={styles.invoiceHead}>
                <View style={styles.cartLineInfo}><Text style={styles.checkoutTitle}>مراجعة الدفع</Text><Text style={styles.checkoutAmount}>{numberFormat.format(totals.total)} د.ع</Text></View>
                <Pressable accessibilityRole="button" disabled={!!busy} onPress={closePaymentReview} style={styles.cartSmallAction}>
                  <Text style={styles.cartSmallText}>رجوع</Text>
                </Pressable>
              </View>
              <ScrollView {...keyboardScrollProps} automaticallyAdjustKeyboardInsets={false} pointerEvents={busy ? 'none' : 'auto'} style={{flex:1,minHeight:0}}
                contentContainerStyle={{paddingBottom:18}}>
                <View style={styles.invoiceContext}>
                  <View style={styles.contextCell}><Text style={styles.contextLabel}>المخزن</Text>
                    <Text style={styles.contextValue}>{warehouseSummary}</Text></View>
                  <Pressable accessibilityRole="button" accessibilityLabel="تعديل العميل" disabled={!!busy} style={[styles.contextCell,styles.contextCustomer]}
                    onPress={editPaymentCustomer}>
                    <Text style={styles.contextLabel}>العميل · تغيير</Text><Text style={styles.contextValue}>{customerSummary}</Text>
                  </Pressable>
                </View>
              <Text style={styles.label}>طريقة الدفع</Text>
              <View style={styles.chips}>
                {([
                  { key: 'cash', label: '💵 نقدي' },
                  { key: 'transfer', label: '🏦 تحويل' },
                  { key: 'debt', label: 'لم تُستلم دفعة' },
                ] as { key: PaymentMethod; label: string }[]).map((option) => (
                  <Chip key={option.key} label={option.label}
                    active={(quickCash ? 'cash' : paymentMethod) === option.key}
                    onPress={() => {
                      setQuickCash(false);
                      setPaymentMethod(option.key);
                      if (option.key === 'debt' || quickCash) setPaid('');
                    }} />
                ))}
              </View>
              {paymentMethod === 'debt' && !quickCash && (
                <Text style={styles.detail}>
                  الدين يحتاج عميلاً، والباقي كله ينضاف بديونه. للواصل الجزئي اختر نقدي أو تحويل.
                </Text>
              )}
              <Text style={styles.label}>الواصل (د.ع)</Text>
              <TextInput editable={busy === null && (quickCash || paymentMethod !== 'debt')}
                accessibilityLabel="الواصل"
                value={quickCash ? String(totals.total) : paid}
                onChangeText={(text) => { setQuickCash(false); setPaid(text); }}
                keyboardType="number-pad"
                placeholder="0"
                placeholderTextColor="#718096"
                style={styles.input}
              />
              <ActionButton
                label="استلمت كامل المبلغ"
                secondary
                disabled={totals.total <= 0 || paymentMethod === 'debt'}
                onPress={() => { setQuickCash(false); setPaid(String(totals.total)); }}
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
                <Text style={styles.totalLine}>الواصل ({paymentMethodLabel(quickCash ? 'cash' : paymentMethod)}): {numberFormat.format(Math.min(quickCash ? totals.total : parseAmount(paid) || 0, totals.total))} د.ع</Text>
                <Text style={styles.totalLine}>
                  الباقي: {numberFormat.format(totals.remaining)} د.ع
                  {totals.remaining > 0 ? ' — ينضاف ديناً على العميل تلقائياً' : ''}
                </Text>
              </View>


                {!quickCash && paymentMethod === 'cash' && parseAmount(paid) > totals.total && <Text style={styles.detail}>الباقي للمشتري: {numberFormat.format(parseAmount(paid) - totals.total)} د.ع (يُسجل مبلغ الفاتورة فقط).</Text>}
                {totals.remaining > 0 && !selectedCustomer && !typedCustomerName &&
                  <ActionButton label="اختيار عميل" secondary disabled={!!busy} onPress={editPaymentCustomer} />}
              </ScrollView>
                {checkoutIssue && <Text accessibilityRole="alert" style={styles.checkoutProblem}>{checkoutIssue}</Text>}
                {!!message && <Text accessibilityRole="alert" style={styles.checkoutProblem}>{message}</Text>}
                <Pressable accessibilityRole="button" accessibilityLabel="تأكيد وحفظ الفاتورة"
                  disabled={!!checkoutIssue || !mayReview} onPress={() => void saveSale()}
                  style={[styles.checkoutConfirm, (!!checkoutIssue || !mayReview) && styles.disabled]}>
                  <Text style={styles.checkoutConfirmText}>{busy === 'sale' ? 'جارٍ حفظ الفاتورة...' : 'تأكيد وحفظ الفاتورة'}</Text>
                </Pressable>
            </View>
          </KeyboardAvoidingView>
        </KeyboardViewport>
      </Modal>

      <Modal visible={stockAlerts.length > 0 && !stockNotice?.dismissed} transparent animationType="fade"
        onRequestClose={dismissStockAlerts}>
        <View style={styles.stockAlertOverlay}>
          <View style={styles.stockAlertPanel}>
            <Text accessibilityRole="alert" style={styles.stockWarningTitle}>⚠️ تنبيه: المخزون منخفض</Text>
            <Text style={styles.stockWarningText}>تم حفظ الفاتورة، وأصبحت الأرصدة التالية منخفضة.</Text>
            <ScrollView style={{ maxHeight: 250 }} keyboardShouldPersistTaps="handled">
              {stockAlerts.map(alert => <Text key={alert.productId} style={styles.stockWarningText}>
                {lowStockWarningText(alert, warehouses.find(w => w.id === alert.warehouseId)?.values.name ?? '')}
              </Text>)}
            </ScrollView>
            <ActionButton label="تم" onPress={dismissStockAlerts} />
          </View>
        </View>
      </Modal>

      <Modal visible={picker !== null} animationType="slide"
        onRequestClose={() => setPicker(null)}>
        <SafeAreaView style={styles.safe}>
          <View style={styles.pickerContent}>
            <View style={styles.top}>
              <ActionButton label="إغلاق ✕" secondary onPress={() => setPicker(null)} />
              <Text style={styles.title}>
                {picker === 'customers' ? '👥 كل العملاء' : '📦 كل المنتجات'}
              </Text>
            </View>
            <TextInput
              accessibilityLabel="بحث في القائمة"
              value={pickerSearch}
              onChangeText={value => { lookupGeneration.current += 1; setCustomerLookupBusy(false); setPickerSearch(value); }}
              onSubmitEditing={() => { if (picker === 'customers') void lookupCompanyCustomers(pickerSearch); }}
              placeholder={picker === 'customers'
                ? '🔎 ابحث بالاسم أو الهاتف أو ID'
                : '🔎 ابحث بالاسم أو SKU أو الباركود'}
              placeholderTextColor="#718096"
              style={[styles.input, styles.pickerSearch]}
            />
            {picker === 'customers' && !!pickerSearch.trim() && (
              <ActionButton label={customerLookupBusy ? 'جارٍ البحث...' : 'بحث في جميع العملاء'}
                disabled={customerLookupBusy} secondary onPress={() => void lookupCompanyCustomers(pickerSearch)} />
            )}
            <ScrollView {...keyboardScrollProps}>
              {picker === 'customers' && (
                <Pressable accessibilityRole="button"
                  onPress={() => { selectCashCustomer(); setPicker(null); }}
                  style={styles.matchRow}>
                  <Text style={styles.productName}>بدون عميل مسجل</Text>
                  <Text style={styles.detail}>بدون عميل مسجل</Text>
                </Pressable>
              )}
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
                : pickerProducts.map((product) => (
                  <Pressable key={product.id} accessibilityRole="button"
                    accessibilityLabel={`إضافة ${product.input.name} للفاتورة`}
                    onPress={() => { addProductLine(product.id); setPicker(null); }}
                    style={styles.matchRow}>
                    <ProductThumb companyId={companyId} product={product} />
                    <Text style={styles.productName}>
                      {product.input.itemType === 'service' ? '🛎️' : '📦'} {product.input.name}
                      {(parseAmount(quantities[product.id] ?? '') || 0) > 0
                        ? `  ✓ ×${numberFormat.format(parseAmount(quantities[product.id] ?? '') || 0)}` : ''}
                    </Text>
                    <Text style={styles.detail}>
                      {stockSummary(product)}
                      {' · '}SKU {product.sku} · {numberFormat.format(parseAmount(product.input.salePrice) || 0)} د.ع
                    </Text>
                  </Pressable>
                ))}
              {picker === 'customers' && pickerCustomers.length === 0 && (
                <Text style={styles.detail}>لا يوجد عملاء مطابقون.</Text>
              )}
              {picker === 'products' && pickerProducts.length === 0 && (
                <Text style={styles.detail}>لا توجد منتجات مطابقة.</Text>
              )}
            </ScrollView>
          </View>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  fastHeader: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, paddingVertical: 8, backgroundColor: '#17344F', borderRadius: 12, marginTop: 6, paddingHorizontal: 10 },
  fastTitle: { fontSize: 17, color: '#FFFFFF', fontWeight: '900', textAlign: 'right' },
  fastCaption: { fontSize: 11, color: '#D9E7FF', textAlign: 'right' },
  fastHeaderButton: { backgroundColor: '#315578', paddingHorizontal: 10, borderRadius: 9, minHeight: 40, justifyContent: 'center' },
  fastHeaderButtonText: { color:'#FFFFFF', fontWeight:'800',fontSize:12 },
  invoiceDraft: { gap:10, paddingBottom:10 },
  invoiceContext: { flexDirection:'row-reverse', alignItems:'stretch', backgroundColor:'#FFFFFF', borderWidth:1,borderColor:'#D8E0EB',borderRadius:13,overflow:'hidden' },
  contextCell: {flex:1,minWidth:0,padding:10,justifyContent:'center',minHeight:54},
  contextCustomer: {borderRightColor:'#D8E0EB',borderRightWidth:1,backgroundColor:'#F7FAFF'},
  contextLabel: {color:'#718096',fontSize:11,textAlign:'right',fontWeight:'700'},
  contextValue: {color:'#17344F',fontSize:13,fontWeight:'900',textAlign:'right',marginTop:4},
  cartPanel: {backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#E0E7EF',borderRadius:14,padding:12,marginTop:2},
  barcodeButton: {minHeight:48,minWidth:55,backgroundColor:'#246BFD',borderRadius:10,alignItems:'center',justifyContent:'center',flexShrink:0},
  barcodeText:{color:'#FFFFFF',fontSize:24,lineHeight:25,fontWeight:'900'},
  barcodeCaption:{color:'#FFFFFF',fontSize:10,fontWeight:'800'},
  invoiceSectionTitle:{color:'#17344F',fontSize:16,fontWeight:'900',textAlign:'right',marginTop:6},
  cartEmpty:{padding:22,alignItems:'center',backgroundColor:'#FFFFFF',borderRadius:14,borderWidth:1,borderColor:'#D8E0EB'},
  cartEmptyTitle:{fontSize:16,fontWeight:'900',color:'#17344F',textAlign:'center'},
  cartLine:{backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#D8E0EB',borderRadius:14,padding:11,gap:8},
  cartLineTop:{flexDirection:'row-reverse',flexWrap:'wrap',alignItems:'center',gap:7},
  cartLineInfo:{flex:1,flexShrink:1,minWidth:100},
  cartLineName:{color:'#17344F',fontSize:15,fontWeight:'900',textAlign:'right'},
  cartLineTotalBox:{alignItems:'flex-start',gap:5,flexShrink:0,maxWidth:'100%'},
  cartLineTotal:{color:'#246BFD',fontSize:15,fontWeight:'900',textAlign:'left'},
  cartStepButton:{width:39,minHeight:42,backgroundColor:'#E8F0FF',borderRadius:9,alignItems:'center',justifyContent:'center'},
  cartStepText:{color:'#246BFD',fontSize:21,fontWeight:'900'},
  cartQuantityInput:{width:47,minHeight:42,borderRadius:8,borderWidth:1,borderColor:'#D8E0EB',textAlign:'center',fontSize:16,fontWeight:'800',color:'#14213D',backgroundColor:'#F6F8FC'},
  cartLineActions:{flexDirection:'row-reverse',justifyContent:'space-between',alignItems:'center',flexWrap:'wrap',gap:8},
  cartSmallAction:{minHeight:36,justifyContent:'center',borderRadius:8,paddingHorizontal:7},
  cartSmallText:{color:'#246BFD',fontWeight:'800',fontSize:13},
  cartDeleteText:{color:'#B3261E',fontWeight:'800',fontSize:12},
  cartLineDetails:{borderTopColor:'#E3EBF5',borderTopWidth:1,paddingTop:6},
  cartOptionRow:{flexDirection:'row-reverse',alignItems:'center',gap:10,padding:12,borderRadius:13,backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#D8E0EB'},
  checkoutOverlay:{flex:1,justifyContent:'flex-end',alignItems:'center',backgroundColor:'rgba(15,27,42,0.42)'},
  sheetBackdrop:{position:'absolute',top:0,bottom:0,left:0,right:0},
  checkoutSheet:{width:'100%',maxWidth:620,height:'86%',maxHeight:'96%',backgroundColor:'#FFFFFF',borderTopLeftRadius:24,borderTopRightRadius:24,paddingHorizontal:16,paddingTop:10,paddingBottom:16,gap:8},
  sheetHandle:{alignSelf:'center',width:60,height:5,borderRadius:5,backgroundColor:'#CED9E6'},
  checkoutAmount:{color:'#12805C',fontWeight:'900',fontSize:24,textAlign:'right'},
  checkoutTitle:{fontSize:20,fontWeight:'900',color:'#17344F',textAlign:'right'},
  checkoutProblem:{color:'#9A4E13',backgroundColor:'#FFF2DB',borderRadius:9,padding:8,textAlign:'right',fontSize:12,lineHeight:19},
  checkoutConfirmText:{color:'#FFFFFF',fontSize:17,fontWeight:'900',textAlign:'center'},
  checkoutConfirm:{backgroundColor:'#16A878',padding:15,minHeight:51,borderRadius:12,alignItems:'center',justifyContent:'center',marginTop:16},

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
  stockAlertOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', alignItems: 'center', justifyContent: 'center', padding: 18 },
  stockAlertPanel: { width: '100%', maxWidth: 430, borderRadius: 16, padding: 18, backgroundColor: '#FFF8EC', gap: 8 },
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
  stickySave: { backgroundColor: '#16A878', borderRadius: 12, paddingHorizontal: 16, paddingVertical: 12, flexShrink: 0 },
  stickySaveText: { color: '#FFFFFF', fontSize: 13, fontWeight: '900', textAlign: 'center' },
});
