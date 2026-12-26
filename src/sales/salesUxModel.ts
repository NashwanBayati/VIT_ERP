export type CustomerMode = 'anonymous' | 'registered';

// Translate only the anonymous legacy sentinel, not arbitrary historic names.
export function displayCustomerName(sale: { customerId?: string; customerName?: string }): string {
  const name = sale.customerName?.trim() ?? '';
  if (!sale.customerId && (!name || ['زبون نقدي', 'بدون عميل', 'بدون عميل مسجل'].includes(name))) return 'بدون عميل مسجل';
  return name || 'اسم غير متاح';
}

export function paymentValidation(input: { mode: CustomerMode; customerId: string; total: number; paid: number; method?: 'cash' | 'transfer' | 'debt' }): string | null {
  if (!input.method) return 'اختر طريقة الدفع.';
  if (input.mode === 'registered' && !input.customerId) return 'اختر عميلاً مسجلاً أو احفظ عميلاً جديداً أولاً.';
  if (!Number.isSafeInteger(input.paid) || input.paid < 0 || input.paid > input.total) return 'المبلغ المستلم يجب أن يكون بين صفر وإجمالي الفاتورة.';
  if (input.total > 0 && input.paid === 0 && input.method !== 'debt') return 'حدد عدم استلام دفعة، أو أدخل المبلغ المستلم.';
  if (input.method === 'debt' && input.paid !== 0) return 'عند عدم استلام دفعة يجب أن يكون المبلغ المستلم صفراً.';
  if (input.mode === 'anonymous' && input.paid < input.total) return 'اختر عميلاً مسجلاً عند وجود مبلغ متبقٍ.';
  return null;
}

export function mergeRows<T extends { id: string }>(current: T[], next: T[]): T[] {
  return [...new Map([...current, ...next].map(row => [row.id, row])).values()];
}
