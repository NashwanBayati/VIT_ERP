export type ActivitySource = 'sales' | 'stockDeficits' | 'products' | 'customers' | 'payments' | 'inventoryMovements' | 'expenses';
export const ACTIVITY_SOURCES: readonly ActivitySource[] = ['sales', 'stockDeficits', 'products', 'customers', 'payments', 'inventoryMovements', 'expenses'];
export const ACTIVITY_LIMIT = 12;
export const READ_LIMIT = 200;
export const sourceDate = (source: ActivitySource) => source === 'stockDeficits' ? 'stockDeficitAt' : source === 'products' || source === 'customers' ? 'updatedAt' : 'createdAt';

export type OwnerActivity = { id: string; source: ActivitySource; title: string; description: string; actor: string; date: number };
const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 120) : '';
const integer = (value: unknown): number | undefined => typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;
function millis(value: unknown): number | undefined {
  if (typeof value !== 'object' || value === null || !('toMillis' in value) || typeof value.toMillis !== 'function') return;
  const n = value.toMillis();
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}
const nf = new Intl.NumberFormat('en-US');
export function activityFromRecord(source: ActivitySource, id: string, companyId: string, ownerUid: string, data: Record<string, unknown>, now: number): OwnerActivity | null {
  const deficitsOnly = source === 'stockDeficits';
  if (deficitsOnly) source = 'sales';
  const update = source === 'products' || source === 'customers';
  const date = millis(data[sourceDate(source)]);
  const actor = text(data[update ? 'updatedBy' : 'createdBy']);
  if (!id || !date || date < now - 7 * 86400000 || date > now + 5 * 60000 || !actor) return null;
  const shortages = source === 'sales' && Array.isArray(data.items) ? data.items.flatMap(item => {
    if (!item || typeof item !== 'object' || item.stockOverride !== true || item.itemType === 'service') return [];
    const before = integer(item.stockBefore), after = integer(item.stockAfter), qty = integer(item.quantity);
    const name = text(item.productName);
    return name && before !== undefined && after !== undefined && after < 0 && qty !== undefined && qty > 0 && before - qty === after
      ? [name + ' · نقص الجرد ' + nf.format(-after) + ' (الرصيد عند البيع ' + nf.format(after) + ')' + (text(item.warehouseName) ? ' · ' + text(item.warehouseName) : '')] : [];
  }) : [];
  if ((actor === ownerUid || deficitsOnly) && !shortages.length) return null;
  let title = '', description = '';
  if (source === 'sales') {
    // Do not attribute returns/payments or later changes to the original seller.
    if (data.companyId !== companyId || !['posted','returned'].includes(String(data.status))) return null;
    const invoice = text(data.invoiceNumber), amount = integer(data.total);
    if (!invoice || amount === undefined || amount < 0) return null;
    title = shortages.length ? '⚠️ بيع رغم نقص الجرد' : 'فاتورة بيع مسجلة';
    description = invoice + ' · ' + nf.format(amount) + ' د.ع' + (data.status === 'returned' ? ' (مرتجعة حالياً)' : '')
      + (shortages.length ? '\n' + shortages.join('\n') : '');
  } else if (source === 'products' || source === 'customers') {
    const name = text(data.name);
    if (!name) return null;
    const created = millis(data.createdAt);
    const isNew = created === date;
    title = (isNew ? 'إضافة ' : 'تعديل ') + (source === 'products' ? 'منتج' : 'عميل');
    description = name;
    if (source === 'products') {
      const price = integer(data.salePrice);
      if (price !== undefined && price >= 0) description += ' · السعر الحالي ' + nf.format(price) + ' د.ع';
    }
  } else if (source === 'payments') {
    const amount = integer(data.amount);
    if (amount === undefined || amount <= 0 || data.direction !== 'customer') return null;
    title = 'دفعة عميل مسجلة';
    description = nf.format(amount) + ' د.ع' + (text(data.invoiceNumber) ? ' · ' + text(data.invoiceNumber) : '');
  } else if (source === 'inventoryMovements') {
    // Movement records are immutable, but do not claim a stock balance here.
    // Sales are already represented by their invoice.
    if (!['adjustment', 'purchase', 'return', 'transfer_in', 'transfer_out'].includes(String(data.type))) return null;
    const quantity = integer(data.quantity);
    if (!quantity) return null;
    title = 'حركة مخزون مسجلة';
    description = (quantity > 0 ? '+' : '') + nf.format(quantity) + ' وحدة';
  } else if (source === 'expenses') {
    const amount = integer(data.amount);
    if (amount === undefined || amount <= 0 || !text(data.title)) return null;
    title = 'مصروف مسجل';
    description = text(data.title) + ' · ' + nf.format(amount) + ' د.ع';
  }
  return { id: JSON.stringify([source, id, date]), source, title, description, actor, date };
}
export function activityStorageKey(companyId: string, uid: string) {
  return JSON.stringify(['vit-owner-activity-v1', companyId, uid]);
}
export function parseReadIds(raw: string | null): string[] {
  try {
    const rows: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(rows) ? rows.filter((item): item is string => typeof item === 'string' && item.length <= 512).slice(-READ_LIMIT) : [];
  } catch { return []; }
}
export function markReadIds(previous: readonly string[], visible: readonly string[]) {
  return [...new Set([...previous, ...visible])].slice(-READ_LIMIT);
}

export type DebtReminder = { id: string; invoice: string; customer: string; due: Date; remaining: number };
export function debtReminderFromSale(id: string, companyId: string, data: Record<string, unknown>): DebtReminder | null {
  const due = millis(data.dueDate);
  const remaining = integer(data.remainingAmount), invoice = text(data.invoiceNumber), customer = text(data.customerName);
  if (!id || data.companyId !== companyId || data.status !== 'posted' ||
      !due || remaining === undefined || remaining <= 0 || !invoice) return null;
  return {id, invoice, customer, due: new Date(due), remaining};
}

export type MarginAdvice = { id: string; invoice: string; loss: number };
export function negativeInvoiceMargin(id: string, companyId: string, data: Record<string, unknown>, now: number): MarginAdvice | null {
  const date = millis(data.createdAt);
  const total = integer(data.total), invoice = text(data.invoiceNumber);
  if (!id || data.companyId !== companyId || data.status !== 'posted' || !date ||
      date < now - 7*86400000 || date > now + 5*60000 || total === undefined || total < 0 ||
      !invoice || !Array.isArray(data.items) || !data.items.length) return null;
  let costs = 0;
  for (const item of data.items) {
    if (!item || typeof item !== 'object') return null;
    const cost = integer(item.unitCost), quantity = integer(item.quantity);
    if (cost === undefined || cost < 0 || quantity === undefined || quantity <= 0 ||
        !Number.isSafeInteger(cost * quantity) || !Number.isSafeInteger(costs + cost*quantity)) return null;
    costs += cost * quantity;
  }
  return costs > total ? {id, invoice, loss: costs-total} : null;
}
