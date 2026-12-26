import { getFirebaseAuth } from '../firebase';

export type Tender = 'cash' | 'transfer';
export type FinanceMode = 'legacy' | 'server-v2';
export type CreditNoteSummary = {
  id: string; saleId: string; invoiceNumber: string; creditNumber: string;
  total: number; receivableCancelled: number; refundDue: number; refundedAmount: number;
  refundStatus: 'not_required' | 'pending' | 'partial' | 'completed'; createdAt?: Date;
};
export type FinanceEvent = { amount: number; method: Tender | 'unknown'; createdAt: Date };
export type FinanceEvents = { payments: FinanceEvent[]; refunds: FinanceEvent[]; activatedAt?: Date };

export class FinanceCommandError extends Error {
  constructor(message: string, readonly uncertain = false) { super(message); }
}

// The client's command ID is chosen before the first attempt and must survive
// ambiguous network failure. The callable endpoint independently validates
// membership, authorization and every field; the user ID is never accepted
// from the request body. No credentials outside the current app are used.
export async function executeFinanceCommand<T>(command: {
  companyId: string; requestId: string; kind: string; [key: string]: unknown;
}): Promise<T> {
  const projectId = process.env.EXPO_PUBLIC_FIREBASE_PROJECT_ID ?? '';
  if (!/^[a-z][a-z0-9-]{4,60}$/.test(projectId)) {
    throw new FinanceCommandError('إعداد خادم المعاملات غير متاح.');
  }
  if (!/^[A-Za-z0-9_-]{16,150}$/.test(command.requestId)) {
    throw new FinanceCommandError('رقم الطلب غير صالح. احتفظ برقم ثابت للطلب عند إعادة المحاولة.');
  }
  const user = getFirebaseAuth().currentUser;
  if (!user) throw new FinanceCommandError('سجّل الدخول أولاً.');
  const token = await user.getIdToken();
  let response: Response;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    response = await fetch(`https://us-central1-${projectId}.cloudfunctions.net/financialCommand`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: command }),
      signal: controller.signal,
    });
  } catch {
    throw new FinanceCommandError('لم نتمكن من تأكيد النتيجة من الخادم. أعد المحاولة بنفس الطلب؛ لا تنشئ طلباً جديداً.', true);
  } finally { clearTimeout(timeout); }
  let envelope: { result?: T; error?: { status?: string; message?: string } };
  try { envelope = await response.json(); } catch {
    throw new FinanceCommandError('لم يتم تأكيد الرد من الخادم. أعد المحاولة بنفس رقم الطلب.', true);
  }
  if (envelope.error || !response.ok) {
    const status = envelope.error?.status;
    const uncertain = response.status >= 500 || !status || ['UNKNOWN', 'INTERNAL', 'DEADLINE_EXCEEDED', 'UNAVAILABLE'].includes(status);
    throw new FinanceCommandError(uncertain
      ? 'لم يتم تأكيد نتيجة الطلب. أعد المحاولة بنفس رقم الطلب.'
      : (envelope.error?.message ?? 'رفض الخادم المعاملة.'), uncertain);
  }
  if (envelope.result === undefined) throw new FinanceCommandError('الرد غير مكتمل؛ أعد المحاولة بنفس الطلب.', true);
  return envelope.result;
}
