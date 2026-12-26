import { collection, documentId, getDocsFromServer, limit, orderBy, query, startAfter } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { collectSalesCsvPages, makeSalesCsv, type SalesCsvRange, type SalesCsvResult } from './salesCsv';

// A fresh, paginated server read of this company's sales ONLY. Legacy invoice
// dates may be in createdAt or soldAt, hence filter after paging; Firestore
// company-scope/read permissions remain authoritative. No exports from cache.
export async function exportCompanySalesCsv(companyId: string, range: SalesCsvRange, isActive = () => true): Promise<SalesCsvResult> {
  const base = collection(getFirebaseDb(), 'companies', companyId, 'sales');
  const records = await collectSalesCsvPages(async cursor => {
    if (!isActive()) throw new Error('Export cancelled');
    const snapshot = await getDocsFromServer(query(base, orderBy(documentId()), ...(cursor ? [startAfter(cursor)] : []), limit(200)));
    if (!isActive()) throw new Error('Export cancelled');
    return { records: snapshot.docs.map(record => ({ id: record.id, data: record.data() })), nextId: snapshot.docs.length === 200 ? snapshot.docs[snapshot.docs.length - 1].id : null };
  });
  if (!isActive()) throw new Error('Export cancelled');
  return makeSalesCsv(records, range);
}

// Separate explicit tap after the asynchronous server read. This preserves a
// fresh browser gesture for mobile Safari and lets the user review the count.
export function downloadPreparedSalesCsv(result: SalesCsvResult): void {
  const url = URL.createObjectURL(new Blob([result.csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url; link.download = result.filename;
  document.body.appendChild(link);
  try { link.click(); } finally {
    link.remove();
    // Safari can consume the blob asynchronously after the link's click.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
