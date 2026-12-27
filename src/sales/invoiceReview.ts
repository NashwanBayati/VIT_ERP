export type ReviewLine = { quantity: number; unitPrice: number; discount: number };
export type InvoiceReviewInput = {
  lines: readonly ReviewLine[];
  invoiceDiscount: number;
  paid: number;
  paymentMethod: 'cash' | 'transfer' | 'debt';
  paymentEntered: boolean;
  hasCustomer: boolean;
};
export function invoiceReviewIssue(input: InvoiceReviewInput): string | null {
  if (!input.lines.length) return 'أضف صنفاً واحداً على الأقل.';
  let subtotal = 0, lineDiscounts = 0;
  for (const line of input.lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 ||
      !Number.isSafeInteger(line.unitPrice) || line.unitPrice < 0 ||
      !Number.isSafeInteger(line.discount) || line.discount < 0) return 'راجع كمية وسعر وخصم كل صنف.';
    const gross = line.quantity * line.unitPrice;
    if (!Number.isSafeInteger(gross) || line.discount > gross ||
      !Number.isSafeInteger(subtotal + gross) || !Number.isSafeInteger(lineDiscounts + line.discount))
      return 'راجع سعر الصنف أو خصمه.';
    subtotal += gross; lineDiscounts += line.discount;
  }
  if (!Number.isSafeInteger(input.invoiceDiscount) || input.invoiceDiscount < 0 ||
      input.invoiceDiscount > subtotal - lineDiscounts) return 'الخصم الكلي أكبر من قيمة الفاتورة أو غير صالح.';
  const total = subtotal - lineDiscounts - input.invoiceDiscount;
  if (!input.paymentEntered && total > 0) return 'حدد المبلغ المستلم فعلاً أو اختر البيع الآجل.';
  if (!Number.isSafeInteger(input.paid) || input.paid < 0) return 'أدخل مبلغاً مستلماً صحيحاً.';
  if (input.paymentMethod === 'debt' && input.paid !== 0) return 'البيع الآجل بدون دفعة؛ اختر النقد أو التحويل لتسجيل دفعة جزئية.';
  if (input.paid < total && !input.hasCustomer) return 'المبلغ المتبقي يحتاج اختيار عميل أو إدخال اسمه.';
  return null;
}
export function resolveBarcodeMatches<T extends { input: { barcode: string } }>(products: readonly T[], raw: string): T[] {
  const code = raw.trim();
  return code ? products.filter(product => product.input.barcode.trim() === code) : [];
}
