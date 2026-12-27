export type LowStockWarning = {
  productId: string;
  productName: string;
  warehouseId: string;
  remaining: number;
  minimum: number;
};

/** The same inclusive threshold used by the dashboard; zero stock is always low. */
export function isLowStock(remaining: number, minimum: number): boolean {
  return Number.isSafeInteger(remaining) && (remaining <= 0 ||
    (Number.isSafeInteger(minimum) && minimum > 0 && remaining <= minimum));
}

/** Compute inside the posting transaction from its actual product and stock reads.
 * No side effects: Firestore may rerun this callback before a successful commit. */
export function saleLowStockWarning(line: {
  productId: string; productName: string; warehouseId: string;
  available: number; quantity: number; isService: boolean;
}, minimumStock: unknown): LowStockWarning | null {
  if (line.isService) return null;
  const minimum = typeof minimumStock === 'number' && Number.isSafeInteger(minimumStock) && minimumStock >= 0
    ? minimumStock : 0;
  const remaining = line.available - line.quantity;
  return isLowStock(remaining, minimum)
    ? { productId: line.productId, productName: line.productName, warehouseId: line.warehouseId, remaining, minimum }
    : null;
}

export function warehouseLowStockWarnings(
  records: readonly { warehouseId: string; productId: string; quantity: number }[],
  products: readonly { id: string; input: { name: string; status: string; itemType: string; minimumStock: string } }[],
  warehouseIds: ReadonlySet<string>,
): LowStockWarning[] {
  const productById = new Map(products.map(product => [product.id, product]));
  return records.flatMap(record => {
    const product = productById.get(record.productId);
    if (!product || product.input.status !== 'active' || product.input.itemType === 'service' ||
      !warehouseIds.has(record.warehouseId)) return [];
    const alert = saleLowStockWarning({ productId: product.id, productName: product.input.name,
      warehouseId: record.warehouseId, available: record.quantity, quantity: 0, isService: false },
      Number(product.input.minimumStock));
    return alert ? [alert] : [];
  });
}

export function lowStockWarningText(warning: LowStockWarning, warehouseName: string): string {
  if (warning.remaining < 0) return `«${warning.productName}» — نقص الجرد: ${-warning.remaining}، الرصيد المسجل: ${warning.remaining}، المخزن: ${warehouseName || warning.warehouseId}`;
  return `«${warning.productName}» — المتبقي ${warning.remaining}، الحد الأدنى ${warning.minimum}، المخزن: ${warehouseName || warning.warehouseId}`;
}
