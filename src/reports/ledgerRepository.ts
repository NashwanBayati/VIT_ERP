import type { Firestore, QueryConstraint } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { collection, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy, query, startAfter, Timestamp, where } from '../sales/firestoreApi';
import {
  assertLedgerCursor, decodeMovement, decodeTender, projectSupplierPayment, projectSupplierPaymentCorrection, ledgerDateBounds, ledgerPermission, ledgerScope,
  LEDGER_PAGE_SIZE, observedLedgerDate, validLedgerId, type LedgerContext, type LedgerCursor, type LedgerIdentity,
  type LedgerPage, type LedgerRecord, type LedgerSource, type MovementRecord,
} from './ledgerModel';

export class LedgerAccessError extends Error {}
export type CurrentStock = { kind: 'found'; quantity: number; observedAt: Date | null } | { kind: 'missing' };
export type LedgerReadApi = {
  context: (identity: LedgerIdentity) => Promise<LedgerContext>;
  page: (identity: LedgerIdentity, source: LedgerSource, cursor?: LedgerCursor | null) => Promise<LedgerPage<LedgerRecord>>;
  currentStock: (identity: LedgerIdentity, movement: MovementRecord) => Promise<CurrentStock>;
};
function requireFresh(metadata: { fromCache: boolean; hasPendingWrites: boolean }) {
  if (metadata.fromCache || metadata.hasPendingWrites) throw new Error('يلزم اتصال بالخادم لعرض سجل موثق؛ لم تعتمد بيانات الذاكرة المحلية.');
}
function validIdentity(identity: LedgerIdentity) {
  if (!validLedgerId(identity.companyId) || !validLedgerId(identity.userId)) throw new LedgerAccessError('نطاق الشركة غير صالح.');
}
export function isLedgerAccessError(error: unknown) {
  return error instanceof LedgerAccessError || (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' && /(?:^|\/)permission-denied$/.test(error.code));
}

// Instance-local cache of current public master names only. It is reset on a
// report refresh/unmount and keyed by company and collection; never a source
// of historical product/warehouse names or monetary information.
export function createReadOnlyLedgerRepository(db: Firestore): LedgerReadApi {
  const names = new Map<string, Promise<{ name: string; sku: string }>>();
  const path = (companyId: string) => ['companies', companyId] as const;
  const access = async (identity: LedgerIdentity) => {
    validIdentity(identity);
    const member = await getDocFromServer(doc(db, ...path(identity.companyId), 'members', identity.userId));
    requireFresh(member.metadata);
    if (!member.exists() || !ledgerPermission(identity.kind, member.data()) || (identity.includeSupplierPayments && !['owner','admin'].includes(String(member.data().role)))) throw new LedgerAccessError('ليس لديك صلاحية عرض هذا التقرير.');
  };
  const lookup = (identity: LedgerIdentity, kind: 'products' | 'warehouses', id: string) => {
    if (!validLedgerId(id)) return Promise.resolve({ name: '', sku: '' });
    const key = JSON.stringify([identity.companyId,kind,id]);
    const cached = names.get(key); if (cached) return cached;
    const read = getDocFromServer(doc(db,...path(identity.companyId),kind,id)).then(snap=>{
      requireFresh(snap.metadata);
      if (!snap.exists()) return { name:'',sku:'' };
      const data = snap.data();
      // Project only fields relevant for locating a movement; never expose costs.
      return { name:typeof data.name==='string'?data.name.trim():'',sku:kind==='products'&&typeof data.sku==='string'?data.sku:'' };
    }).catch(() => ({ name:'',sku:'' }));
    names.set(key,read); return read;
  };
  return {
    async context(identity) {
      await access(identity);
      if (identity.kind === 'movement') return { financeMode:'unknown',activatedAt:null };
      // Explicit config read distinguishes legacy/missing data from a v2 start.
      const config = await getDocFromServer(doc(db,...path(identity.companyId),'financeControl','config'));
      requireFresh(config.metadata);
      if (!config.exists()) return { financeMode:'legacy',activatedAt:null };
      const data=config.data();
      return { financeMode:data.mode==='server-v2'?'server-v2':data.mode==='legacy'?'legacy':'unknown',activatedAt:data.mode==='server-v2'?observedLedgerDate(data.activatedAt):null };
    },
    async page(identity, source, cursor) {
      assertLedgerCursor(identity,source,cursor);
      await access(identity);
      // Only company-scoped collections; date range uses the server creation
      // timestamp, not invoiceDate/backdating. All mode orders by document ID
      // so old undated/malformed records remain visible rather than disappearing.
      const base = collection(db,...path(identity.companyId),source);
      const constraints: QueryConstraint[] = [];
      if (identity.range.mode === 'period') {
        const bounds=ledgerDateBounds(identity.range);
        constraints.push(where('createdAt','>=',Timestamp.fromDate(bounds.start)),where('createdAt','<',Timestamp.fromDate(bounds.end)),orderBy('createdAt','desc'),orderBy(documentId(),'desc'));
        if (cursor) constraints.push(startAfter(cursor.lastCreatedAt,cursor.lastId));
      } else {
        constraints.push(orderBy(documentId()));
        if (cursor) constraints.push(startAfter(cursor.lastId));
      }
      // One lookahead record makes hasMore truthful without an empty final tap.
      constraints.push(limit(LEDGER_PAGE_SIZE+1));
      const snapshot=await getDocsFromServer(query(base,...constraints));
      requireFresh(snapshot.metadata);
      const docs=snapshot.docs.slice(0,LEDGER_PAGE_SIZE);
      const last=docs[docs.length-1];
      const next = last && snapshot.docs.length>LEDGER_PAGE_SIZE ? {
        scope:ledgerScope(identity),source,lastId:last.id,...(identity.range.mode==='period'?{lastCreatedAt:last.data().createdAt}:{}),
      } : null;
      if (next && next.lastId===cursor?.lastId) throw new Error('تعذر تأكيد الصفحة التالية.');
      const rows: LedgerRecord[] = source === 'inventoryMovements'
        ? await Promise.all(docs.map(async entry=>{
          const movement=decodeMovement(entry.id,entry.data());
          const [product,warehouse]=await Promise.all([lookup(identity,'products',movement.productId),lookup(identity,'warehouses',movement.warehouseId)]);
          return {...movement,productLabel:product.name,productSku:product.sku,warehouseLabel:warehouse.name};
        }))
        : await Promise.all(docs.map(async entry=>{
          if(source==='supplierPayments'){
            const correction=await getDocFromServer(doc(db,...path(identity.companyId),'supplierPaymentCorrections',entry.id));requireFresh(correction.metadata);
            return projectSupplierPayment(entry.id,entry.data(),correction.exists()?correction.data():null,identity.companyId);
          }
          if(source==='supplierPaymentCorrections'){
            const original=await getDocFromServer(doc(db,...path(identity.companyId),'supplierPayments',entry.id));requireFresh(original.metadata);
            return projectSupplierPaymentCorrection(entry.id,entry.data(),original.exists()?original.data():null,identity.companyId);
          }
          return decodeTender(source,entry.id,entry.data(),identity.companyId);
        }));
      // Reconfirm the access after asynchronous name reads, so a permission
      // change during paging cannot render an old scope's new rows.
      await access(identity);
      return {records:rows,next};
    },
    async currentStock(identity,movement) {
      if(identity.kind!=='movement'||movement.source!=='inventoryMovements'||!validLedgerId(movement.productId)||!validLedgerId(movement.warehouseId)) throw new Error('مرجع المخزون غير متاح.');
      await access(identity);
      const stockId=`${movement.warehouseId}_${movement.productId}`;
      // Read the exact current projection, never sum historical movements.
      const snapshot=await getDocFromServer(doc(db,...path(identity.companyId),'warehouseStock',stockId));
      requireFresh(snapshot.metadata);
      if(!snapshot.exists())return {kind:'missing'};
      const data=snapshot.data();
      if(data.productId!==movement.productId||data.warehouseId!==movement.warehouseId||typeof data.quantity!=='number'||!Number.isSafeInteger(data.quantity))throw new Error('سجل الرصيد الحالي غير صالح أو متضارب.');
      await access(identity);
      return {kind:'found',quantity:data.quantity,observedAt:observedLedgerDate(data.updatedAt)};
    },
  };
}
export function readOnlyLedgerRepository() { return createReadOnlyLedgerRepository(getFirebaseDb()); }
