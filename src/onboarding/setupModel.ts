/** Pure guide model. Only actual, live data can mark a setup task saved. */
export type GuideStepId = 'company' | 'contact' | 'logo' | 'catalog' | 'warehouse' | 'stock' | 'customer' | 'supplier' | 'worker';
export type OptionalStepId = 'contact' | 'logo' | 'stock' | 'customer' | 'supplier' | 'worker';
export type StepState = 'done' | 'todo' | 'unknown' | 'waiting' | 'skipped' | 'not-needed';
export type GuidePreferences = { opened: boolean; skipped: OptionalStepId[]; finished: boolean };
const OPTIONAL: OptionalStepId[] = ['contact', 'logo', 'stock', 'customer', 'supplier', 'worker'];

export type GuideEvidence = {
  profile: { name: string; phone: string; email: string; address: string; logoUrl: string } | null;
  products: { id: string; input: { itemType: 'service' | 'product'; status: 'active' | 'inactive'; name: string; salePrice: string } }[] | null;
  warehouses: { id: string; values: { status: 'active' | 'inactive' }; incomplete: boolean }[] | null;
  stock: { warehouseId: string; productId: string; quantity: number }[] | null;
  hasCustomer: boolean | null;
  hasSupplier: boolean | null;
  hasWorker: boolean | null;
};

export type GuideStep = {
  id: GuideStepId; title: string; text: string; example: string; href: string;
  action: string; optional: boolean; state: StepState;
};

export const emptyGuidePreferences = (open: boolean): GuidePreferences => ({ opened: open, skipped: [], finished: false });
export const guideStorageKey = (companyId: string, uid: string) =>
  'vit.setup.v2.' + encodeURIComponent(JSON.stringify([companyId, uid]));

export function readGuidePreferences(raw: string | null, open: boolean): GuidePreferences {
  if (!raw) return emptyGuidePreferences(open);
  try {
    const data = JSON.parse(raw) as Partial<GuidePreferences> | null;
    if (!data || typeof data.opened !== 'boolean') return emptyGuidePreferences(open);
    const skipped = Array.isArray(data.skipped) ? OPTIONAL.filter((id) => data.skipped?.includes(id)) : [];
    return { opened: data.opened, skipped, finished: data.finished === true };
  } catch {
    return emptyGuidePreferences(open);
  }
}

export function isResolved(state: StepState): boolean {
  return ['done', 'skipped', 'not-needed'].includes(state);
}

export function toggleOptionalStep(preferences: GuidePreferences, step: GuideStep): GuidePreferences {
  if (!step.optional || !OPTIONAL.includes(step.id as OptionalStepId) || step.state === 'waiting' || step.state === 'not-needed' || step.state === 'done') {
    return preferences;
  }
  const id = step.id as OptionalStepId;
  return { ...preferences, finished: false, skipped: preferences.skipped.includes(id)
    ? preferences.skipped.filter((value) => value !== id) : [...preferences.skipped, id] };
}

function evidenceState(value: boolean | null): StepState {
  return value === null ? 'unknown' : value ? 'done' : 'todo';
}
function hasPrice(text: string): boolean {
  return /^\d+$/.test(text.trim()) && Number.isSafeInteger(Number(text));
}
function realName(name: string): boolean {
  return Boolean(name.trim()) && name.trim() !== 'شركة تجريبية';
}

export function deriveGuide(evidence: GuideEvidence, skipped: readonly OptionalStepId[] = []): GuideStep[] {
  const { profile, products, warehouses, stock } = evidence;
  const active = products?.filter((p) => p.input.status === 'active') ?? null;
  const physical = active?.filter((p) => p.input.itemType === 'product') ?? null;
  const activeWarehouses = warehouses?.filter((w) => !w.incomplete && w.values.status === 'active') ?? null;
  const validWarehouse = new Set(activeWarehouses?.map(w => w.id));
  const physicalIds = new Set(physical?.map(p => p.id));
  const serviceOnly = physical !== null && active !== null && active.length > 0 && physical.length === 0;
  const requiresStock = physical !== null && physical.length > 0;
  const stateWithoutCatalog: StepState = physical === null ? 'unknown' : 'waiting';
  const warehouseState: StepState = serviceOnly ? 'not-needed' : !requiresStock ? stateWithoutCatalog
    : evidenceState(activeWarehouses === null ? null : activeWarehouses.length > 0);
  const stockState: StepState = serviceOnly ? 'not-needed' : !requiresStock ? stateWithoutCatalog
    : activeWarehouses === null || stock === null ? 'unknown'
      : activeWarehouses.length === 0 ? 'waiting'
        : evidenceState(stock.some(row => physicalIds.has(row.productId) && validWarehouse.has(row.warehouseId)
          && Number.isSafeInteger(row.quantity) && row.quantity > 0));

  const steps: GuideStep[] = [
    { id: 'company', title: 'اسم الشركة', optional: false, href: '/profile', action: 'افتح ملف الشركة',
      text: 'هذا الاسم يظهر في التطبيق والفواتير. افتح ملف الشركة واضغط تعديل، واكتب اسم محلك الحقيقي ثم حفظ.',
      example: 'محل النور للأجهزة',
      state: evidenceState(profile === null ? null : realName(profile.name)) },
    { id: 'contact', title: 'بيانات التواصل', optional: true, href: '/profile', action: 'أضف بيانات التواصل',
      text: 'من ملف الشركة اضغط تعديل، وسجّل ما تريد من رقم الهاتف أو البريد أو العنوان. يمكنك الاكتفاء بما يناسبك ثم حفظ.',
      example: 'العنوان: بغداد، المنصور',
      state: evidenceState(profile === null ? null : Boolean(profile.phone.trim() || profile.email.trim() || profile.address.trim())) },
    { id: 'logo', title: 'شعار الشركة', optional: true, href: '/profile', action: 'اختيار شعار',
      text: 'في ملف الشركة اضغط تعديل ثم اختر شعارك من صور الجهاز. لا يوجد شعار؟ تستطيع تخطي الخطوة.',
      example: 'صورة شعار محلك',
      state: evidenceState(profile === null ? null : /^https:\/\//.test(profile.logoUrl.trim())) },
    { id: 'catalog', title: 'أول منتج أو خدمة', optional: false,
      href: active?.length ? '/master-data/products' : '/master-data/products?action=new',
      action: active?.length ? 'افتح المنتجات والخدمات' : 'أضف أول منتج أو خدمة',
      text: 'اختر منتجاً إذا تبيع بضاعة، أو خدمةً إذا تبيع عملاً مثل الحلاقة. اكتب الاسم، الوحدة وسعر البيع الحقيقي ثم حفظ.',
      example: 'كابل شحن، قطعة، 5,000 د.ع أو قص شعر، خدمة، 10,000 د.ع',
      state: evidenceState(active === null ? null : active.some(p => p.input.name.trim() && hasPrice(p.input.salePrice))) },
    { id: 'warehouse', title: 'المخزن الأول', optional: false, href: '/master-data/warehouses?action=new',
      action: 'إنشاء مخزن', text: 'إذا عندك بضاعة فعلية تحتاج مخزناً. سمّه واختر له رمزاً بسيطاً ثم حفظ. لا نحتاج مخزناً للمحل الذي يقدم خدمات فقط.',
      example: 'اسم المخزن: المخزن الرئيسي، الرمز: MAIN', state: warehouseState },
    { id: 'stock', title: 'إدخال أول كمية افتتاحية', optional: true, href: '/sales?view=stock',
      action: 'إدخال كمية المخزون',
      text: 'اختر إدخال كمية، ثم المنتج والمخزن، واكتب كمية موجودة فعلاً واضغط إضافة الكمية إلى المخزون. لا تضف بضاعة غير موجودة.',
      example: 'إذا عندك فعلاً 10 كابلات في المخزن، أدخل 10 فقط.',
      state: stockState },
    { id: 'customer', title: 'عميل أول', optional: true, href: '/master-data/customers?action=new', action: 'أضف عميلاً',
      text: 'سجل اسم عميل حقيقي ورقم هاتفه إذا توفر، ثم حفظ. تستطيع إضافة العميل عند الحاجة.',
      example: 'الاسم: أحمد (مثال توضيحي فقط)', state: evidenceState(evidence.hasCustomer) },
    { id: 'supplier', title: 'مورد أول', optional: true, href: '/master-data/suppliers?action=new', action: 'أضف مورداً',
      text: 'سجل اسم من يزوّد محلك بالبضاعة ورقم هاتفه إذا توفر، ثم حفظ.',
      example: 'مكتب التوريدات (مثال)', state: evidenceState(evidence.hasSupplier) },
    { id: 'worker', title: 'دعوة عامل', optional: true, href: '/workers', action: 'افتح العمال والصلاحيات',
      text: 'إن كان عندك عامل، اختر دعوة جديدة وحدد صلاحياته، ثم أنشئ رابط الدعوة وشاركه معه بنفسك. تقدر تكمل وحدك بدون دعوة.',
      example: 'عامل مبيعات بصلاحية المبيعات فقط', state: evidenceState(evidence.hasWorker) },
  ];
  return steps.map(step => step.optional && skipped.includes(step.id as OptionalStepId) && !isResolved(step.state) && step.state !== 'waiting'
    ? { ...step, state: 'skipped' } : step);
}

/** The query parameter provides the visible, draft-safe way back to setup from
 * a real form. It is not a completion signal or authorization. */
export function setupDestination(href: string, token: number): string {
  return href + (href.includes('?') ? '&' : '?') + 'setup=1&t=' + token;
}

export const STEP_LABEL: Record<StepState, string> = {
  done: 'محفوظ ✓', todo: 'لم يُحفظ', unknown: 'غير متحقق', waiting: 'بانتظار خطوة سابقة',
  skipped: 'تم التخطي', 'not-needed': 'غير مطلوب للخدمات',
};
