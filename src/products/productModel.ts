export type ProductInput = {
  name: string;
  unit: string;
  barcode: string;
  description: string;
  notes: string;
  categoryId: string;
  purchasePrice: string;
  salePrice: string;
  minimumStock: string;
  status: 'active' | 'inactive';
  itemType: 'product' | 'service';
};

export type ProductValues = {
  name: string;
  unit: string;
  barcode: string;
  description: string;
  notes: string;
  categoryId: string;
  purchasePrice?: number;
  salePrice?: number;
  minimumStock?: number;
  status: 'active' | 'inactive';
  itemType: 'product' | 'service';
};

export class ProductValidationError extends Error {}

// Legacy services created before itemType existed were stored as products
// with unit «خدمة» (e.g. SKUs 108-112). Treat them as services everywhere
// stock-related so they never appear in stock entry or low-stock warnings.
export function resolveItemType(data: { itemType?: unknown; unit?: unknown }): 'product' | 'service' {
  return data.itemType === 'service'
    || (typeof data.unit === 'string' && data.unit.trim() === 'خدمة')
    ? 'service' : 'product';
}

const limits = { name: 120, unit: 40, barcode: 80, description: 1000, notes: 1000, categoryId: 150 } as const;
const amountFields = ['purchasePrice', 'salePrice', 'minimumStock'] as const;

export function validateProduct(input: ProductInput): ProductValues {
  if (input.status !== 'active' && input.status !== 'inactive') throw new ProductValidationError('حالة المنتج غير صحيحة.');
  const result: ProductValues = {
    name: input.name.trim(), unit: input.unit.trim(), barcode: input.barcode.trim(),
    description: input.description.trim(), notes: input.notes.trim(), categoryId: input.categoryId.trim(),
    status: input.status,
    itemType: resolveItemType(input),
  };
  if (!result.name || !result.unit) throw new ProductValidationError('اسم المنتج والوحدة مطلوبان.');
  for (const field of Object.keys(limits) as (keyof typeof limits)[]) {
    if (result[field].length > limits[field]) throw new ProductValidationError('إحدى القيم طويلة جداً.');
  }
  if (result.categoryId.includes('/')) throw new ProductValidationError('التصنيف غير صحيح.');
  for (const field of amountFields) {
    const text = input[field].trim().replace(/[٠-٩۰-۹]/g, (digit) => {
      const code = digit.charCodeAt(0);
      return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
    });
    if (!text) continue;
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
      throw new ProductValidationError('أدخل مبالغ وكميات صحيحة غير سالبة.');
    }
    result[field] = Number(text);
  }
  return result;
}

export function emptyProduct(): ProductInput {
  return {
    name: '', unit: '', barcode: '', description: '', notes: '', categoryId: '',
    purchasePrice: '', salePrice: '', minimumStock: '', status: 'active', itemType: 'product',
  };
}

export type OpeningStockDraft = { warehouseId: string; quantity: string };
export type OpeningStock = { warehouseId: string; quantity: number };

export function validateOpeningStock(input: ProductInput, draft?: OpeningStockDraft): OpeningStock | undefined {
  if (!draft || (!draft.warehouseId && !draft.quantity.trim())) return undefined;
  if (resolveItemType(input) === 'service' || input.status !== 'active') {
    throw new ProductValidationError('الرصيد الأولي متاح للمنتجات النشطة فقط.');
  }
  if (!draft.warehouseId || draft.warehouseId.includes('/') || draft.warehouseId.length > 150) {
    throw new ProductValidationError('اختر المخزن للرصيد الأولي.');
  }
  const normalized = draft.quantity.trim().replace(/[٠-٩۰-۹]/g, digit => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x6f0 ? code - 0x6f0 : code - 0x660);
  });
  const quantity = Number(normalized);
  if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(quantity) || quantity <= 0) {
    throw new ProductValidationError('أدخل كمية أولية صحيحة أكبر من صفر.');
  }
  return { warehouseId: draft.warehouseId, quantity };
}
