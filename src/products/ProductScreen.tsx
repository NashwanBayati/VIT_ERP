import { keyboardScrollProps } from '../components/KeyboardViewport';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { ActivityIndicator, FlatList, Image, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useCompanySession, isCompanyAdmin } from '../session/CompanySession';
import { masterDataRepository } from '../masterData/repository';
import { emptyProduct, ProductValidationError, validateProduct, validateOpeningStock, type OpeningStockDraft, type ProductInput } from './productModel';
import { deleteProductImage, loadProductImage, uploadProductImage } from './productImages';
import { productRepository, type CategoryRecord, type ProductRecord } from './repository';
import { matchesSearch } from '../searchText';
import { ErpMaskHeader } from '../components/ErpMask';
import { useWorkspaceDraftGuard } from '../components/useWorkspaceDraftGuard';
import { DetailFields, RecordTabs, RecordTable, SelectedRecord, useRecordWorkspace } from '../components/RecordWorkspace';
import { masterCommands, upsertVisibleRecord } from '../components/recordWorkspaceModel';
import { printRecord } from '../components/recordPrint';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal';

// Keep in sync with the deployed Firestore and Storage rules.
const PRODUCT_WRITES_ENABLED = true;

const fields: { key: keyof ProductInput; label: string; required?: boolean; numeric?: boolean; multiline?: boolean }[] = [
  { key: 'name', label: 'اسم المنتج', required: true },
  { key: 'unit', label: 'الوحدة', required: true },
  { key: 'barcode', label: 'الباركود' },
  { key: 'description', label: 'الوصف', multiline: true },
  { key: 'purchasePrice', label: 'سعر الشراء (د.ع)', numeric: true },
  { key: 'salePrice', label: 'سعر البيع (د.ع)', numeric: true },
  { key: 'minimumStock', label: 'الحد الأدنى للمخزون', numeric: true },
  { key: 'notes', label: 'ملاحظات', multiline: true },
];

function ProductImage({ companyId, productId, imageId, large = false }: { companyId: string; productId: string; imageId: string; large?: boolean }) {
  const [image, setImage] = useState<{ uri: string; dispose: () => void } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    let loaded: { uri: string; dispose: () => void } | undefined;
    loadProductImage(companyId, productId, imageId).then((result) => {
      if (active) { loaded = result; setImage(result); } else result.dispose();
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; loaded?.dispose(); };
  }, [companyId, productId, imageId]);
  if (error) return <Text style={styles.error}>تعذر تحميل الصورة. تحقق من الاتصال والصلاحيات.</Text>;
  if (!image) return <ActivityIndicator color="#246BFD" />;
  return <Image source={{ uri: image.uri }} style={large ? styles.imageLarge : styles.image} accessibilityLabel="صورة المنتج" resizeMode="contain" />;
}

function Button({ label, onPress, disabled = false, secondary = false }: {
  label: string; onPress: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled}
    style={[secondary ? styles.secondaryButton : styles.button, disabled && styles.disabled]} onPress={onPress}>
    <Text style={secondary ? styles.secondaryText : styles.buttonText}>{label}</Text>
  </Pressable>;
}

function formatNumber(value: string | number | undefined): string {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number.toLocaleString('en-US') : String(value ?? '—');
}

export function ProductScreen() {
  const { companyId, user } = useCompanySession();
  return <CompanyProductScreen key={JSON.stringify([companyId, user.uid])} />;
}

function CompanyProductScreen() {
  const session = useCompanySession();
  const { companyId, user } = session;
  const canOpenStock = isCompanyAdmin(session) || session.permissions.inventory;
  const [openingStock, setOpeningStock] = useState<OpeningStockDraft>({ warehouseId: '', quantity: '' });
  const newProductId = useRef<string | null>(null);
  const saveLock = useRef(false);
  const [records, setRecords] = useState<ProductRecord[]>([]);
  const [categories, setCategories] = useState<CategoryRecord[]>([]);
  const [nextId, setNextId] = useState<string | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [canEdit, setCanEdit] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [moreBusy, setMoreBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [form, setForm] = useState<ProductInput | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const { action, t } = useLocalSearchParams<{ action?: string; t?: string }>();
  const handledAction = useRef<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; imageId?: string } | null>(null);
  const [selectedImage, setSelectedImage] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [categoryName, setCategoryName] = useState('');
  const [search, setSearch] = useState('');

  const [warehouses, setWarehouses] = useState<{ id: string; name: string }[]>([]);
  const [stock, setStock] = useState<{ warehouseId: string; productId: string; quantity: number }[]>([]);
  const generation = useRef(0);
  const mounted = useRef(false);
  const listRef = useRef<FlatList<ProductRecord>>(null);
  const searchRef = useRef<ComponentRef<typeof TextInput>>(null);

  useEffect(() => {
    let active = true;
    mounted.current = true;
    generation.current += 1;
    Promise.all([
      productRepository().list(companyId),
      productRepository().categories(companyId),
      masterDataRepository().canEdit(companyId, user.uid),
      productRepository().stockAndWarehouses(companyId).catch(() => ({ warehouses: [], stock: [] })),
    ]).then(([page, list, allowed, stockData]) => {
      if (!active) return;
      setRecords(page.records); setNextId(page.nextId); setCategories(list); setCanEdit(allowed);
      setWarehouses(stockData.warehouses); setStock(stockData.stock); setState('ready');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; mounted.current = false; generation.current += 1; };
  }, [companyId, user.uid, attempt]);

  // Open the add form once per authorized "new" deep link, just like
  // customers and warehouses. Refreshing after save must not re-open it.
  useEffect(() => {
    if (action !== 'new' || state !== 'ready' || !canEdit || !PRODUCT_WRITES_ENABLED) return;
    const key = `${companyId}-new-${t ?? ''}`;
    if (handledAction.current === key) return;
    if (form || saving) { handledAction.current = key; return; }
    // Handle the external route event once, without overriding an active form.
    const timer = setTimeout(() => {
      handledAction.current = key;
      newProductId.current = null; setOpeningStock({ warehouseId: '', quantity: '' });
      setEditing(null); setForm(emptyProduct()); setSelectedImage(null);
      setRemoveImage(false); setMessage(null);
    }, 0);
    return () => clearTimeout(timer);
  }, [action, t, state, canEdit, companyId, form, saving]);

  const refresh = () => {
    generation.current += 1; setMoreBusy(false); setState('loading'); setAttempt((value) => value + 1);
  };
  const loadMore = async () => {
    if (!nextId || moreBusy) return;
    const request = generation.current;
    setMoreBusy(true);
    try {
      const page = await productRepository().list(companyId, nextId);
      if (!mounted.current || request !== generation.current) return;
      setRecords((current) => [...current, ...page.records.filter((item) => !current.some((old) => old.id === item.id))]);
      setNextId(page.nextId);
    } catch {
      if (mounted.current && request === generation.current) setMessage('تعذر تحميل المزيد. تحقق من الاتصال وحاول مجدداً.');
    } finally {
      if (mounted.current && request === generation.current) setMoreBusy(false);
    }
  };
  const pickImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
      if (!result.canceled) { setSelectedImage(result.assets[0]); setRemoveImage(false); }
    } catch { setMessage('تعذر اختيار الصورة من الجهاز.'); }
  };
  const addCategory = async () => {
    if (!canEdit || !PRODUCT_WRITES_ENABLED || saving) return;
    setSaving(true); setMessage(null);
    try {
      await productRepository().addCategory(companyId, categoryName);
      const list = await productRepository().categories(companyId);
      if (mounted.current) { setCategories(list); setCategoryName(''); }
    } catch { if (mounted.current) setMessage('تعذر إضافة التصنيف. تحقق من الاسم والاتصال والصلاحية.'); }
    finally { if (mounted.current) setSaving(false); }
  };
  const save = async (formOverride?: ProductInput) => {
    const activeForm = formOverride ?? form;
    if (!activeForm || !canEdit || !PRODUCT_WRITES_ENABLED || saving || saveLock.current) return;
    saveLock.current = true;
    setSaving(true); setMessage(null);
    let product = editing;
    try {
      validateProduct(activeForm);
      const repo = productRepository();
      if (product) await repo.update(companyId, product.id, activeForm, user.uid);
      else {
        const opening = canOpenStock && activeForm.itemType === 'product' && activeForm.status === 'active'
          ? openingStock : undefined;
        validateOpeningStock(activeForm, opening);
        const id = newProductId.current ?? repo.newProductId(companyId);
        newProductId.current = id;
        product = { id: await repo.create(companyId, activeForm, user.uid, { productId: id, openingStock: opening }) };
        // Refresh stock even if the image step fails. Product and opening stock
        // were both confirmed, so subsequent edits must not add stock.
        const balances = await repo.stockAndWarehouses(companyId, product.id).catch(() => null);
        if (mounted.current && balances) {
          setStock(balances.stock); setWarehouses(balances.warehouses);
        }
        if (mounted.current) setEditing(product);
      }
      if (selectedImage || (removeImage && product.imageId)) {
        const oldId = product.imageId;
        const newId = selectedImage ? repo.newImageId(companyId, product.id) : undefined;
        if (selectedImage && newId) await uploadProductImage(companyId, product.id, newId, selectedImage);
        try {
          await repo.setImage(companyId, product.id, oldId, newId, user.uid);
        } catch (error) {
          let current: string | undefined;
          try { current = await repo.imageId(companyId, product.id); }
          catch { throw new Error('حُفظ المنتج لكن تعذر التحقق من حالة الصورة. أعد تحميل الصفحة قبل المحاولة مجدداً.'); }
          if (current !== newId) {
            if (newId) {
              try { await deleteProductImage(companyId, product.id, newId); }
              catch { throw new Error('حُفظ المنتج لكن تعذر ربط الصورة وتنظيف الملف المرفوع. يلزم مراجعة التخزين.'); }
            }
            throw error;
          }
        }
        product = { id: product.id, imageId: newId };
        if (mounted.current) { setEditing(product); setSelectedImage(null); setRemoveImage(false); }
        if (oldId) {
          try { await deleteProductImage(companyId, product.id, oldId); }
          catch { throw new Error('حُفظ المنتج والصورة الجديدة، لكن تعذر حذف الصورة القديمة من التخزين.'); }
        }
      }
      const savedId = product.id;
      const confirmed = await repo.getById(companyId, savedId).catch(() => null);
      if (mounted.current) {
        newProductId.current = null; setOpeningStock({ warehouseId: '', quantity: '' });
        setForm(null); setEditing(null); setSelectedImage(null); setRemoveImage(false); setSearch('');
        if (confirmed) {
          setRecords(current => upsertVisibleRecord(current, confirmed));
          workspace.open(savedId); setMessage(confirmed.input.barcode ? `تم حفظ الباركود ${confirmed.input.barcode} تلقائياً مع المنتج.` : 'تم الحفظ وعرض السجل المحدد.');
        } else {
          setRecords(current => current.filter(row => row.id !== savedId));
          workspace.clear(); setMessage('تم الحفظ، لكن تعذر التحقق من المنتج. أعد فتح القائمة ولا تكرر الإنشاء.');
          refresh();
        }
      }
    } catch (error) {
      if (mounted.current) {
        const detail = error instanceof ProductValidationError ? error.message
          : error instanceof Error && /[\u0600-\u06FF]/.test(error.message) ? error.message
          : 'تحقق من الاتصال والصلاحية أو أعد تحميل الصفحة إذا عُدّلت الصورة من جهاز آخر.';
        setMessage(`${product ? 'قد تكون بيانات المنتج حُفظت. ' : ''}${detail}`);
      }
    } finally { saveLock.current = false; if (mounted.current) setSaving(false); }
  };
  const startEditing = (record?: ProductRecord) => {
    newProductId.current = null; setOpeningStock({ warehouseId: '', quantity: '' });
    if (record) workspace.open(record.id); else workspace.clear();
    setEditing(record ? { id: record.id, imageId: record.imageId } : null);
    setForm(record ? { ...record.input } : emptyProduct());
    setSelectedImage(null); setRemoveImage(false); setMessage(null);
    listRef.current?.scrollToOffset({ offset: 0, animated: true });
  };
  const stockSummaryFor = (productId: string) => warehouses
    .map((warehouse) => ({
      name: warehouse.name,
      quantity: stock.find(
        (item) => item.warehouseId === warehouse.id && item.productId === productId,
      )?.quantity ?? 0,
    }))
    .sort((a, b) => b.quantity - a.quantity);
  // Partial search: every typed word must match name/SKU/barcode/ID or a
  // warehouse where the product is stocked («تشيبس», «تشيبس ليز», «بغداد»).
  const visibleRecords = records.filter((record) => matchesSearch([
    record.id, record.sku, record.input.name, record.input.barcode,
    record.input.unit, record.input.description,
    categories.find((c) => c.id === record.input.categoryId)?.name ?? '',
    ...stockSummaryFor(record.id).filter((e) => e.quantity !== 0).map((e) => e.name),
  ].join(' '), search));
  const scopedRecords = state === 'ready' ? visibleRecords : [];
  const workspace = useRecordWorkspace(scopedRecords, `${companyId}:${user.uid}:products`);
  const currentRecord = workspace.selected;
  const tab = form ? 'details' : currentRecord ? workspace.tab : 'list';
  const canWrite = canEdit && PRODUCT_WRITES_ENABLED;
  const commands = masterCommands(currentRecord?.input.status, canWrite,
    state === 'ready', false, saving || !!form);
  const fieldsFor = (item: ProductRecord) => [
    { label: 'الاسم', value: item.input.name },
    { label: 'رقم السجل', value: item.id },
    { label: 'رمز المنتج', value: item.sku },
    { label: 'التصنيف', value: categories.find(c => c.id === item.input.categoryId)?.name ?? 'بدون تصنيف' },
    { label: 'النوع', value: item.input.itemType === 'service' ? 'خدمة بدون مخزون' : 'منتج يخصم مخزون' },
    ...fields.filter(field => field.key !== 'name').map(field => ({ label: field.label, value: item.input[field.key] || '—' })),
    { label: 'الحالة', value: item.input.status === 'active' ? 'نشط' : 'غير نشط' },
    { label: 'آخر تعديل بواسطة', value: item.editorName ?? 'غير مسجل' },
    ...(item.input.itemType === 'service' ? [] : stockSummaryFor(item.id).map(entry => ({
      label: `رصيد مخزن ${entry.name}`, value: `${formatNumber(entry.quantity)} ${item.input.unit}`,
    }))),
  ];
  const header = (
    <>

      <Text style={styles.muted}>بيانات الشركة الحالية فقط. رقم الصنف يُنشأ تلقائياً.</Text>
      {!PRODUCT_WRITES_ENABLED && <Text style={styles.notice}>الحفظ والصور غير مفعّلين حتى مراجعة ونشر قواعد الحماية.</Text>}
      {state === 'ready' && !canEdit && <Text style={styles.notice}>صلاحيتك تتيح عرض البيانات فقط.</Text>}
      <RecordTabs busy={saving} tab={tab} count={scopedRecords.length} detailsEnabled={!!currentRecord || !!form}
        listEnabled={!form} onList={workspace.list} onDetails={() => workspace.open()} />
      {form && (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{editing ? 'تعديل المنتج / الخدمة' : 'إضافة منتج / خدمة'}</Text>
          <Text style={styles.label}>النوع *</Text>
          <View style={styles.options}>
            <Button label="منتج يخصم مخزون" onPress={() => setForm({ ...form, itemType: 'product' })}
              disabled={saving} secondary={form.itemType !== 'product'} />
            <Button label="خدمة بدون مخزون" onPress={() => { setOpeningStock({ warehouseId: '', quantity: '' }); setForm({ ...form, itemType: 'service' }); }}
              disabled={saving} secondary={form.itemType !== 'service'} />
          </View>
          <Text style={styles.muted}>{form.itemType === 'service'
            ? 'الخدمة تُباع بسعرها ولا تحتاج رصيد مخزون (مثل حلاقة أو صيانة).'
            : 'المنتج يُخصم من المخزون عند البيع ويحتاج رصيداً كافياً.'}</Text>
          {fields.map((field) => (
            <View key={field.key}>
              <Text style={styles.label}>{field.label}{field.required ? ' *' : ''}</Text>
              <TextInput accessibilityLabel={field.label} value={form[field.key]}
                onChangeText={(text) => setForm((current) => current && { ...current, [field.key]: text })}
                editable={!saving} keyboardType={field.numeric ? 'number-pad' : 'default'}
                multiline={field.multiline} style={styles.input} />
              {field.key === 'barcode' && (
                <Button label="▦ مسح الباركود بالكاميرا" onPress={() => setScannerOpen(true)} disabled={saving} secondary />
              )}
            </View>
          ))}
          {!editing && canOpenStock && form.itemType === 'product' && form.status === 'active' && (
            <View>
              <Text style={styles.label}>المخزن والرصيد الأولي (اختياري)</Text>
              <Text style={styles.muted}>اختر المخزن وأدخل الكمية الموجودة فعلياً. سيُحفظ الرصيد مع المنتج مرة واحدة.</Text>
              <View style={styles.options}>
                <Button label="بدون رصيد أولي" onPress={() => setOpeningStock({ warehouseId: '', quantity: '' })}
                  disabled={saving} secondary={!!openingStock.warehouseId} />
                {warehouses.map(warehouse => <Button key={warehouse.id} label={warehouse.name}
                  onPress={() => setOpeningStock(current => ({ ...current, warehouseId: warehouse.id }))}
                  disabled={saving} secondary={openingStock.warehouseId !== warehouse.id} />)}
              </View>
              {!warehouses.length && <Text style={styles.muted}>لا يوجد مخزن نشط متاح حالياً. يمكنك حفظ المنتج بدون رصيد وإدخال الكمية لاحقاً.</Text>}
              {!!openingStock.warehouseId && <>
                <Text style={styles.label}>الكمية الأولية *</Text>
                <TextInput accessibilityLabel="الكمية الأولية" value={openingStock.quantity}
                  onChangeText={quantity => setOpeningStock(current => ({ ...current, quantity }))}
                  editable={!saving} keyboardType="number-pad" style={styles.input} />
              </>}
            </View>
          )}
          <Text style={styles.label}>التصنيف (اختياري)</Text>
          <View style={styles.options}>
            <Button label="بدون تصنيف" onPress={() => setForm({ ...form, categoryId: '' })} disabled={saving} secondary={form.categoryId !== ''} />
            {categories.map((category) => <Button key={category.id} label={category.name} onPress={() => setForm({ ...form, categoryId: category.id })} disabled={saving} secondary={form.categoryId !== category.id} />)}
          </View>
          <TextInput accessibilityLabel="اسم التصنيف الجديد" value={categoryName} onChangeText={setCategoryName} editable={!saving}
            placeholder="اسم تصنيف جديد" style={styles.input} maxLength={120} />
          <Button label="إضافة تصنيف" onPress={() => void addCategory()} disabled={saving || !categoryName.trim()} secondary />
          <Text style={styles.label}>الصورة (اختيارية، حتى 5 ميغابايت)</Text>
          {selectedImage ? <Image source={{ uri: selectedImage.uri }} style={styles.image} accessibilityLabel="الصورة المختارة" />
            : editing?.imageId && !removeImage ? <ProductImage key={editing.imageId} companyId={companyId} productId={editing.id} imageId={editing.imageId} /> : null}
          <Button label="اختيار صورة" onPress={() => void pickImage()} disabled={saving} secondary />
          {(selectedImage || (editing?.imageId && !removeImage)) && <Button label="إزالة الصورة" onPress={() => { setSelectedImage(null); setRemoveImage(true); }} disabled={saving} secondary />}
          <Button label={`الحالة: ${form.status === 'active' ? 'نشط' : 'غير نشط'} (تغيير)`}
            onPress={() => { if (form.status === 'active') setOpeningStock({ warehouseId: '', quantity: '' }); setForm({ ...form, status: form.status === 'active' ? 'inactive' : 'active' }); }} disabled={saving} secondary />
          <Text style={styles.muted}>آخر محرر يُسجّل تلقائياً.</Text>
          <Button label={saving ? 'جارٍ الحفظ...' : 'حفظ'} onPress={() => void save()} disabled={saving} />
          <Button label="إلغاء" onPress={() => { newProductId.current = null; setOpeningStock({ warehouseId: '', quantity: '' }); setForm(null); setEditing(null); setMessage(null); if (!currentRecord) workspace.list(); }} disabled={saving} secondary />
        </View>
      )}
      {scannerOpen && <BarcodeScannerModal
        visible
        onClose={() => setScannerOpen(false)}
        onScanned={(value) => {
          setScannerOpen(false);
          if (!form) return;
          const nextForm = { ...form, barcode: value };
          setForm(nextForm);
          if (editing) {
            // Existing product: persist the scanned barcode immediately.
            void save(nextForm);
          } else {
            setMessage(`تم مسح الباركود ${value} وتعبئته تلقائياً. أكمل اسم المنتج وسعره ثم احفظ، وسيُحفظ الباركود معه في Firebase.`);
          }
        }}
      />}
      {message && <Text accessibilityRole="alert" style={message.startsWith('تم الحفظ وعرض') ? styles.success : styles.error}>{message}</Text>}
      {state === 'loading' && <ActivityIndicator style={styles.loading} color="#246BFD" />}
      {state === 'error' && <View style={styles.card}><Text style={styles.error}>تعذر تحميل المنتجات أو التصنيفات. تحقق من الاتصال والصلاحيات.</Text><Button label="إعادة المحاولة" onPress={refresh} secondary /></View>}
      {state === 'ready' && tab === 'list' && (
        <TextInput ref={searchRef} accessibilityLabel="بحث عن منتج" value={search}
          onChangeText={(text) => { setSearch(text); workspace.clear(); }}
          placeholder="ابحث بالاسم أو رمز المنتج أو الباركود أو المخزن"
          placeholderTextColor="#718096" style={styles.searchInput} />
      )}
      {state === 'ready' && tab === 'list' && <>
        <RecordTable disabled={saving} selectedId={currentRecord?.id} onSelect={workspace.select}
          columns={[{ label: 'الصنف', flex: 1.6 }, { label: 'سعر البيع' }, { label: 'الحالة', flex: 0.8 }]}
          rows={scopedRecords.map(item => ({
            id: item.id, label: item.input.name,
            cells: [{ value: item.input.name, secondary: item.sku },
              { value: `${formatNumber(item.input.salePrice)} د.ع`, secondary: item.input.itemType === 'service'
                ? 'خدمة' : `رصيد ${formatNumber(stockSummaryFor(item.id).reduce((sum, entry) => sum + entry.quantity, 0))}` },
              { value: item.input.status === 'active' ? 'نشط' : 'غير نشط', tone: item.input.status === 'active' ? 'good' : 'neutral' }],
          }))} />
        {currentRecord && <SelectedRecord title={currentRecord.input.name} subtitle={currentRecord.sku}
          index={workspace.index} total={scopedRecords.length} onMove={workspace.move} busy={saving} />}
      </>}
    </>
  );
  useWorkspaceDraftGuard(!!form, saving, () => { newProductId.current = null; setOpeningStock({ warehouseId: '', quantity: '' }); setForm(null); setEditing(null); setSelectedImage(null); setRemoveImage(false); setMessage(null); workspace.list(); });
  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.fixedCommands}>
        <ErpMaskHeader selectedLabel={currentRecord?.input.name}
        title="📦 المنتجات"
        actions={[
          { key: 'new', label: 'إضافة منتج', disabled: !commands.create, onPress: () => startEditing() },
          { key: 'view', disabled: !currentRecord || !!form, onPress: () => { workspace.open(); listRef.current?.scrollToOffset({ offset: 0, animated: true }); } },
          ...(form ? [{ key: 'save' as const, disabled: !canWrite || saving, onPress: () => void save() }] : [
            { key: 'edit' as const, disabled: !commands.edit, onPress: () => { if (currentRecord) startEditing(currentRecord); } },
            { key: 'delete' as const, label: 'تعطيل', disabled: !commands.deactivate,
              onPress: () => { if (!currentRecord) return; startEditing(currentRecord);
                setForm({ ...currentRecord.input, status: 'inactive' });
                setMessage('راجع الحالة «غير نشط» واضغط حفظ لتأكيد التعطيل. الحذف النهائي ممنوع لحماية الفواتير.');
              } },
          ]),
          { key: 'print', disabled: !commands.print || !!form, onPress: () => { if (currentRecord) void printRecord('بيانات المنتج', fieldsFor(currentRecord)); } },
        ]}
      />
      </View>
      <FlatList ref={listRef} contentContainerStyle={styles.content}
        data={tab === 'details' && currentRecord && !form ? [currentRecord] : []}
        keyExtractor={item => item.id} {...keyboardScrollProps} ListHeaderComponent={header}
        renderItem={({ item }) => <>
          <SelectedRecord title={item.input.name} subtitle={item.sku}
            index={workspace.index} total={scopedRecords.length} onMove={workspace.move} busy={saving} />
          <View style={styles.card}>
            {item.imageId
              ? <ProductImage key={item.imageId} companyId={companyId} productId={item.id} imageId={item.imageId} large />
              : <Text style={{ textAlign: 'center', fontSize: 45 }}>{item.input.itemType === 'service' ? '🛎️' : '📦'}</Text>}
          </View>
          <DetailFields fields={fieldsFor(item)} />
        </>}
        ListFooterComponent={tab === 'list' && state === 'ready' && nextId
          ? <Button label={moreBusy ? 'جارٍ التحميل...' : 'عرض المزيد'} onPress={() => void loadMore()} disabled={moreBusy} secondary />
          : undefined}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#F6F8FC' },
  fixedCommands: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingBottom: 4, backgroundColor: '#EEF2F8' },
  content: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 14, paddingTop: 8, paddingBottom: 36 },
  top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { color: '#14213D', fontSize: 20, fontWeight: '800', textAlign: 'right', writingDirection: 'rtl' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, marginTop: 14 },
  cardTitle: { color: '#14213D', fontSize: 17, fontWeight: '700', textAlign: 'right' },
  label: { color: '#263853', fontWeight: '600', textAlign: 'right', marginTop: 12, marginBottom: 5 },
  input: { borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 10, padding: 10, color: '#14213D', textAlign: 'right' },
  options: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 6 },
  button: { backgroundColor: '#246BFD', borderRadius: 10, padding: 12, marginTop: 10, alignItems: 'center' },
  buttonText: { color: '#fff', fontWeight: '700', textAlign: 'center' },
  secondaryButton: { backgroundColor: '#EEF4FF', borderRadius: 10, padding: 10, marginTop: 10, alignItems: 'center' },
  secondaryText: { color: '#246BFD', fontWeight: '700', textAlign: 'center' },
  disabled: { opacity: 0.5 },
  detail: { color: '#43516A', textAlign: 'right', marginTop: 5 },
  muted: { color: '#718096', textAlign: 'right', marginTop: 8 },
  notice: { color: '#806018', backgroundColor: '#FFF8E7', borderRadius: 10, padding: 12, textAlign: 'right', marginTop: 12 },
  success: { color: '#137047', textAlign: 'right', lineHeight: 20, marginTop: 10, fontWeight: '700' },
  error: { color: '#B3261E', textAlign: 'right', marginTop: 10 },
  loading: { margin: 20 },
  image: { width: 120, height: 120, borderRadius: 10, alignSelf: 'flex-end', marginTop: 10 },
  searchInput: {
    borderWidth: 1, borderColor: '#D8E0EB', borderRadius: 12, padding: 13,
    color: '#14213D', textAlign: 'right', fontSize: 14,
    backgroundColor: '#FFFFFF', marginTop: 14,
  },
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
    backgroundColor: '#EEF4FF', borderRadius: 12,
    paddingHorizontal: 16, paddingVertical: 13,
  },
  counter: { color: '#43516A', fontWeight: '800', fontSize: 13 },

  bigCard: { backgroundColor: '#fff', borderRadius: 22, padding: 16, marginTop: 14, borderWidth: 1, borderColor: '#E3EBF7', shadowColor: '#246BFD', shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
  idRow: { flexDirection: 'row-reverse', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 12 },
  statusPill: { fontWeight: '800', fontSize: 13, overflow: 'hidden', borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 },
  statusActive: { color: '#0B7A43', backgroundColor: '#E4F7EC' },
  statusInactive: { color: '#B3261E', backgroundColor: '#FDECEA' },
  idPill: { color: '#43516A', backgroundColor: '#EEF4FF', fontWeight: '700', fontSize: 11, overflow: 'hidden', borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  hero: { flexDirection: 'row-reverse', gap: 12 },
  heroImage: { flex: 1.25, minHeight: 190, backgroundColor: '#EEF5FF', borderRadius: 18, alignItems: 'center', justifyContent: 'center', padding: 10 },
  heroEmoji: { fontSize: 64 },
  imageLarge: { width: '100%', height: 190, borderRadius: 14 },
  heroSide: { flex: 1, gap: 12 },
  priceBox: { backgroundColor: '#246BFD', borderRadius: 18, padding: 14, flex: 1, justifyContent: 'center' },
  priceLabel: { color: '#DCE9FF', fontWeight: '800', fontSize: 13, textAlign: 'right' },
  priceValue: { color: '#FFFFFF', fontWeight: '900', fontSize: 23, textAlign: 'right', marginTop: 4 },
  stockBox: { backgroundColor: '#F4F8FF', borderWidth: 1, borderColor: '#DCE9FF', borderRadius: 18, padding: 14, flex: 1, justifyContent: 'center' },
  stockLabel: { color: '#43516A', fontWeight: '800', fontSize: 13, textAlign: 'right' },
  stockValue: { color: '#14213D', fontWeight: '900', fontSize: 21, textAlign: 'right', marginTop: 4 },
  stockState: { fontWeight: '800', fontSize: 13, textAlign: 'right', marginTop: 4 },
  stockOk: { color: '#0B7A43' },
  stockLow: { color: '#B3261E' },
  bigName: { color: '#14213D', fontSize: 22, fontWeight: '900', textAlign: 'right', marginTop: 16 },
  bigSubtitle: { color: '#718096', fontSize: 14, fontWeight: '700', textAlign: 'right', marginTop: 4 },
  warehouseBox: { backgroundColor: '#F8FAFF', borderRadius: 16, padding: 14, marginTop: 14 },
  warehouseTitle: { color: '#14213D', fontWeight: '900', fontSize: 14, textAlign: 'right', marginBottom: 8 },
  warehouseRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 5, borderTopWidth: 1, borderTopColor: '#E8EEF7' },
  warehouseName: { color: '#43516A', fontSize: 13, fontWeight: '700', textAlign: 'right', flex: 1 },
  warehouseQty: { color: '#14213D', fontSize: 13, fontWeight: '900' },
  tileGrid: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10, marginTop: 14 },
  tile: { width: '48%', flexGrow: 1, backgroundColor: '#F8FAFF', borderWidth: 1, borderColor: '#E8EEF7', borderRadius: 16, padding: 14, alignItems: 'flex-end' },
  tileIcon: { fontSize: 22, marginBottom: 6 },
  tileLabel: { color: '#718096', fontSize: 12, fontWeight: '800', textAlign: 'right' },
  tileValue: { color: '#14213D', fontSize: 15, fontWeight: '900', textAlign: 'right', marginTop: 3 },
});
