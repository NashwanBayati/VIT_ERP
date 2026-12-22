export type MasterKind = 'customers' | 'products' | 'warehouses' | 'suppliers';
export type FieldName = 'name' | 'phoneNumber' | 'address' | 'sku' | 'barcode' | 'unit' |
  'purchasePrice' | 'salePrice' | 'minimumStock' | 'code' | 'email' | 'businessName' |
  'notes' | 'customerCategory' | 'creditLimit' | 'itemType';
export type MasterValues = Partial<Record<FieldName, string | number>> & {
  name: string;
  status: 'active' | 'inactive';
};
export type FormValues = Partial<Record<FieldName, string>> & { status: 'active' | 'inactive' };

type Field = {
  name: FieldName;
  label: string;
  required?: boolean;
  numeric?: boolean;
  maxLength: number;
};

type Definition = { title: string; singular: string; icon: string; fields: Field[] };

export class MasterValidationError extends Error {}

const name: Field = { name: 'name', label: 'الاسم', required: true, maxLength: 120 };
const phone: Field = { name: 'phoneNumber', label: 'رقم الهاتف', maxLength: 40 };
const address: Field = { name: 'address', label: 'العنوان', maxLength: 300 };

export const definitions: Record<MasterKind, Definition> = {
  customers: {
    title: 'العملاء', singular: 'عميل', icon: '👥',
    fields: [
      name, phone, address,
      { name: 'email', label: 'البريد الإلكتروني', maxLength: 254 },
      { name: 'businessName', label: 'اسم النشاط التجاري', maxLength: 120 },
      { name: 'customerCategory', label: 'فئة العميل', maxLength: 80 },
      { name: 'creditLimit', label: 'الحد الائتماني (د.ع)', numeric: true, maxLength: 16 },
      { name: 'notes', label: 'ملاحظات', maxLength: 1000 },
    ],
  },
  suppliers: { title: 'الموردون', singular: 'مورد', icon: '🚚', fields: [name, phone, address] },
  warehouses: {
    title: 'المخازن', singular: 'مخزن', icon: '🏬',
    fields: [name, { name: 'code', label: 'رمز المخزن', required: true, maxLength: 60 }],
  },
  products: {
    title: 'المنتجات', singular: 'منتج', icon: '📦',
    fields: [
      name,
      { name: 'sku', label: 'رمز المنتج', required: true, maxLength: 60 },
      { name: 'barcode', label: 'الباركود', maxLength: 80 },
      { name: 'unit', label: 'الوحدة', required: true, maxLength: 40 },
      { name: 'purchasePrice', label: 'سعر الشراء (د.ع) — للخدمة اتركه فارغاً', numeric: true, maxLength: 16 },
      { name: 'salePrice', label: 'سعر البيع (د.ع)', required: true, numeric: true, maxLength: 16 },
      { name: 'minimumStock', label: 'حد التنبيه للكمية (عدد صحيح)', numeric: true, maxLength: 16 },
      { name: 'itemType', label: 'النوع: product منتج / service خدمة', maxLength: 10 },
    ],
  },
};

export function isMasterKind(value: unknown): value is MasterKind {
  return value === 'customers' || value === 'products' || value === 'warehouses' || value === 'suppliers';
}

function normalizeDigits(value: string): string {
  return value.replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  });
}

export function validateMasterForm(kind: MasterKind, form: FormValues): MasterValues {
  const result: MasterValues = { name: '', status: form.status };
  if (form.status !== 'active' && form.status !== 'inactive') throw new MasterValidationError('حالة السجل غير صحيحة.');
  for (const field of definitions[kind].fields) {
    const text = (form[field.name] ?? '').trim();
    if (text.length > field.maxLength) throw new MasterValidationError(`القيمة طويلة جداً: ${field.label}.`);
    if (field.required && !text) throw new MasterValidationError(`يرجى إدخال ${field.label}.`);
    if (field.name === 'email' && text && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) {
      throw new MasterValidationError('يرجى إدخال بريد إلكتروني صحيح.');
    }
    if (field.numeric && field.name !== 'name') {
      if (!text && !field.required) continue;
      const digits = normalizeDigits(text);
      if (!/^\d+$/.test(digits)) throw new MasterValidationError(`أدخل عدداً صحيحاً غير سالب في ${field.label}.`);
      const value = Number(digits);
      if (!Number.isSafeInteger(value)) throw new MasterValidationError(`القيمة كبيرة جداً: ${field.label}.`);
      result[field.name] = value;
    } else {
      result[field.name] = text;
    }
  }
  return result;
}

export function emptyForm(kind: MasterKind): FormValues {
  const form: FormValues = { status: 'active' };
  for (const field of definitions[kind].fields) form[field.name] = '';
  return form;
}
