import { getFirebaseDb } from '../firebase';
import { collection, documentId, getDocsFromServer, limit, orderBy, query, startAfter } from '../company/firestoreApi';
import { cursorPage, type Page } from '../components/listPagination';
import type { ExpenseRecord } from '../sales/repository';

export type ExpenseCursor = { timestamp: unknown; id: string };
const date = (value: unknown) => {
  const candidate = value as { toDate?: () => Date } | undefined;
  return typeof candidate?.toDate === 'function' ? candidate.toDate() : undefined;
};
function decodeExpense(id: string, data: Record<string, unknown>): ExpenseRecord {
  if (typeof data.title !== 'string' || typeof data.amount !== 'number' || !Number.isSafeInteger(data.amount) || data.amount < 0) {
    throw new Error('Invalid expense record');
  }
  const recurrence = data.recurrence === 'daily' || data.recurrence === 'weekly' || data.recurrence === 'monthly'
    || data.recurrence === 'yearly' || data.recurrence === 'custom' ? data.recurrence : 'once';
  return { id, title: data.title, amount: data.amount,
    category: typeof data.category === 'string' ? data.category : 'عام', note: typeof data.note === 'string' ? data.note : '',
    createdAt: date(data.occurrenceDate) ?? date(data.createdAt), recurrence,
    intervalDays: typeof data.intervalDays === 'number' && Number.isSafeInteger(data.intervalDays) && data.intervalDays >= 0 ? data.intervalDays : undefined,
    startDate: date(data.startDate), occurrenceDate: date(data.occurrenceDate),
    recurringFrom: typeof data.recurringFrom === 'string' ? data.recurringFrom : undefined };
}
export async function listExpensePage(companyId: string, after?: ExpenseCursor): Promise<Page<ExpenseRecord, ExpenseCursor>> {
  const snapshot = await getDocsFromServer(query(collection(getFirebaseDb(), 'companies', companyId, 'expenses'),
    orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'),
    ...(after ? [startAfter(after.timestamp, after.id)] : []), limit(51)));
  if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) throw new Error('Expense list requires a current connection');
  return cursorPage(snapshot.docs, 50, entry => decodeExpense(entry.id, entry.data()),
    entry => ({ timestamp: entry.data().createdAt, id: entry.id }));
}
