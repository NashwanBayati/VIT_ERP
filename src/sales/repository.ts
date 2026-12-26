import type { Firestore, CollectionReference, DocumentData } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { masterDataRepository } from '../masterData/repository';
import { productRepository } from '../products/repository';
import { resolveItemType } from '../products/productModel';
import { baghdadDateKey, parseBaghdadDate, collectPages, snapshotUnitCost } from '../finance/reporting';
import { boundedDirectSearch, exact, searchableText } from '../components/directSearchModel';
import { normalizePermissions, type Permissions } from '../company/permissions';
import { planRecurringExpense, recurrenceFingerprint, type RecurrencePlan, type RecurrenceTemplate } from '../expenses/recurrencePlan';
import { executeFinanceCommand, acknowledgeFinanceRequest, FinanceCommandError, type FinanceMode, type Tender, type CreditNoteSummary, type FinanceEvent, type FinanceEvents } from '../finance/commandClient';
import {
  nextExpenseDue, type ExpenseRecurrence,
} from '../expenses/expensePeriod';

import {
  collection, deleteField, doc, documentId, startAfter, getDocFromServer, getDocsFromServer, limit, orderBy, query,
  runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc, where,
} from './firestoreApi';

export { expensePeriodShare } from '../expenses/expensePeriod';
export { nextExpenseDue };
export type { ExpenseRecurrence };

export type SalesBrowseResource = 'customers' | 'warehouses' | 'products' | 'stock' | 'sales';
export type SalesBrowseCursor = string | { seconds: number; nanoseconds: number; id: string };
export type SalesBrowseCursors = Partial<Record<SalesBrowseResource, SalesBrowseCursor | null>>;
export type SalesBrowseOptions = { view?: 'new' | 'invoices' | 'stock' | 'hub'; only?: SalesBrowseResource; after?: SalesBrowseCursor; exact?: string };

export type SalesRole = 'owner' | 'admin' | 'sales' | 'warehouse' | 'accounting' | null;

export type StockBalance = {
  id: string;
  warehouseId: string;
  productId: string;
  quantity: number;
};

export type InvoiceItem = {
  productId: string;
  warehouseId?: string;
  warehouseName?: string;
  itemType?: 'product' | 'service';
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  // Historical purchase price at posting, never reconstructed from today's catalog.
  unitCost?: number;
  discount: number;
  total: number;
};

export type PaymentMethod = 'cash' | 'transfer' | 'debt';

export type RecentSale = {
  id: string;
  invoiceNumber: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  dueDate?: Date;
  invoiceDate?: Date;
  warehouseName: string;
  items: InvoiceItem[];
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  paymentMethod?: PaymentMethod;
  note?: string;
  itemCount: number;
  costComplete?: boolean;
  financeVersion?: 2; initialPaidAmount?: number; initialRemainingAmount?: number;
  tenderCashAmount?: number; tenderTransferAmount?: number; creditNote?: CreditNoteSummary;
  sellerIdentity?: {name:string;logoUrl?:string;publicAddress?:string;publicPhone?:string};
  status: 'posted' | 'returned' | 'cancelled' | 'draft';
  createdAt?: Date;
};

export type SavedInvoice = RecentSale & { queuedOffline?: boolean };

export type PendingSale = {
  id: string;
  tempNumber: string;
  status: 'pending' | 'posted' | 'conflict' | 'cancelled';
  customerName: string;
  createdByName: string;
  total: number;
  clientCreatedAt: number;
  invoiceNumber?: string;
  conflictMessage?: string;
  conflictProduct?: string;
  conflictRequested?: number;
  conflictAvailable?: number;
};

export function isOfflineError(error: unknown): boolean {
  const code = (error as { code?: string })?.code ?? '';
  const message = error instanceof Error ? error.message : '';
  return /unavailable|failed-precondition|deadline-exceeded|network|offline/i.test(`${code} ${message}`);
}

export function browserOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

export type SaleItemInput = {
  productId: string; quantity: number; warehouseId?: string;
  // Editable per-line price/discount on the invoice; defaults to product price.
  unitPrice?: number; discount?: number;
};

export type ExpenseRecord = {
  id: string; title: string; amount: number; category: string; note: string;
  createdAt?: Date; recurrence: ExpenseRecurrence; intervalDays?: number;
  startDate?: Date; occurrenceDate?: Date; recurringFrom?: string;
};

export type CreateSaleInput = {
  warehouseId: string;
  customerId?: string;
  items: SaleItemInput[];
  discount: number;
  paidAmount: number;
  dueDate?: Date;
  invoiceDate?: Date;
  paymentMethod?: PaymentMethod;
  note?: string;
  // Owner/admin approved selling beyond available stock (negative stock).
  allowStockOverride?: boolean;
  stockOverrideReason?: string;
};

export class SalesValidationError extends Error {}

export class StockConflictError extends SalesValidationError {
  constructor(
    message: string,
    readonly productName: string,
    readonly requested: number,
    readonly available: number,
  ) { super(message); }
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function requireAmount(value: number, label: string): number {
  if (!isNonNegativeInteger(value)) {
    throw new SalesValidationError(`أدخل مبلغاً صحيحاً غير سالب في ${label}.`);
  }
  return value;
}

function stockId(warehouseId: string, productId: string): string {
  return `${warehouseId}_${productId}`;
}

function roleOf(data: Record<string, unknown> | undefined): SalesRole {
  if (!data || data.status !== 'active') return null;
  const role = data.role;
  return role === 'owner' || role === 'admin' || role === 'sales' ||
    role === 'warehouse' || role === 'accounting' ? role : null;
}

export function canSell(role: SalesRole, permissions?: Permissions): boolean {
  return role === 'owner' || role === 'admin'
    || (permissions ? permissions.sales : role === 'sales');
}

export function canManageStock(role: SalesRole, permissions?: Permissions): boolean {
  return role === 'owner' || role === 'admin'
    || (permissions ? permissions.inventory : role === 'warehouse');
}

function memberAccess(data: Record<string, unknown> | undefined) {
  const role = roleOf(data);
  return { role, permissions: normalizePermissions(role ?? undefined, data?.permissions) };
}

function observedDate(value: unknown): Date | undefined {
  const date = (value as {toDate?: () => Date} | undefined)?.toDate?.();
  return date instanceof Date && Number.isFinite(date.getTime()) ? date : undefined;
}

function financeMetadata(data: Record<string, unknown>): Pick<RecentSale, 'financeVersion'|'initialPaidAmount'|'initialRemainingAmount'|'tenderCashAmount'|'tenderTransferAmount'|'creditNote'|'sellerIdentity'> {
  const note = typeof data.creditNote === 'object' && data.creditNote !== null ? data.creditNote as Record<string, unknown> : null;
  const creditNote = note && typeof note.id==='string' && typeof note.saleId==='string' && typeof note.invoiceNumber==='string' && typeof note.creditNumber==='string'
    && isNonNegativeInteger(note.total) && isNonNegativeInteger(note.receivableCancelled) && isNonNegativeInteger(note.refundDue)
    && isNonNegativeInteger(note.refundedAmount) && note.refundedAmount <= note.refundDue
    && note.receivableCancelled + note.refundDue === note.total
    && ['not_required','pending','partial','completed'].includes(String(note.refundStatus))
    ? { id:note.id,saleId:note.saleId,invoiceNumber:note.invoiceNumber,creditNumber:note.creditNumber,total:note.total,
      receivableCancelled:note.receivableCancelled,refundDue:note.refundDue,refundedAmount:note.refundedAmount,
      refundStatus:note.refundStatus as CreditNoteSummary['refundStatus'],createdAt:observedDate(note.createdAt) } : undefined;
  const seller = typeof data.sellerIdentity==='object' && data.sellerIdentity!==null ? data.sellerIdentity as Record<string,unknown> : null;
  return {
    financeVersion:data.financeVersion===2?2:undefined,
    initialPaidAmount:isNonNegativeInteger(data.initialPaidAmount)?data.initialPaidAmount:undefined,
    initialRemainingAmount:isNonNegativeInteger(data.initialRemainingAmount)?data.initialRemainingAmount:undefined,
    tenderCashAmount:isNonNegativeInteger(data.tenderCashAmount)?data.tenderCashAmount:undefined,
    tenderTransferAmount:isNonNegativeInteger(data.tenderTransferAmount)?data.tenderTransferAmount:undefined,
    creditNote,
    sellerIdentity:seller&&typeof seller.name==='string'?{name:seller.name,...(typeof seller.logoUrl==='string'?{logoUrl:seller.logoUrl}:{}),...(typeof seller.publicAddress==='string'?{publicAddress:seller.publicAddress}:{}),...(typeof seller.publicPhone==='string'?{publicPhone:seller.publicPhone}:{})}:undefined,
  };
}

function decodeRecurrence(id:string,data:Record<string,unknown>|undefined):RecurrenceTemplate {
  const start=observedDate(data?.startDate);
  if(!data||typeof data.title!=='string'||!isNonNegativeInteger(data.amount)||data.amount<=0||!start||data.recurringFrom||
    !['daily','weekly','monthly','yearly','custom'].includes(String(data.recurrence)))throw new SalesValidationError('المصروف المتكرر غير متاح.');
  return {id,title:data.title,amount:data.amount,category:typeof data.category==='string'?data.category:'عام',
    note:typeof data.note==='string'?data.note:'',recurrence:data.recurrence as ExpenseRecurrence,
    intervalDays:typeof data.intervalDays==='number'?data.intervalDays:undefined,startDate:start};
}

export function createSalesRepository(db: Firestore) {
  const company = (companyId: string) => ['companies', companyId] as const;
  const completeDocs = (base: CollectionReference<DocumentData>) => collectPages(async (after) => {
    const page = await getDocsFromServer(query(base, orderBy(documentId()),
      ...(after ? [startAfter(after)] : []), limit(200)));
    if (page.metadata.fromCache || page.metadata.hasPendingWrites) {
      throw new Error('Complete report requires an up-to-date connection');
    }
    return { records: page.docs, nextId: page.size === 200 ? page.docs[page.size - 1].id : null };
  });

  return {
    newFinanceRequestId(companyId: string): string {
      return doc(collection(db, ...company(companyId), 'financeCommands')).id;
    },
    async financeMode(companyId: string): Promise<FinanceMode> {
      // Read from the server before writes; neither a stale local cache nor
      // unknown configuration should permit fallback to client mutations.
      const snapshot = await getDocFromServer(doc(db, ...company(companyId), 'financeControl', 'config'));
      if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) {
        throw new SalesValidationError('تحقق من الاتصال قبل تنفيذ المعاملات المالية.');
      }
      if (!snapshot.exists() || snapshot.data().mode === 'legacy') return 'legacy';
      if (snapshot.data().mode === 'server-v2') return 'server-v2';
      throw new SalesValidationError('إعداد المعاملات المالية غير معروف؛ تواصل مع الإدارة.');
    },
    async confirmedFinanceSale(companyId:string,saleId:string):Promise<SavedInvoice>{
      const snapshot=await getDocFromServer(doc(db,...company(companyId),'sales',saleId));
      if(!snapshot.exists()||snapshot.metadata.fromCache||snapshot.metadata.hasPendingWrites) {
        throw new FinanceCommandError('تم إرسال الطلب لكن لم يتم تأكيد قراءة الفاتورة. أعد المحاولة بنفس رقم الطلب.', true);
      }
      const d=snapshot.data();
      if(typeof d.invoiceNumber!=='string'||!isNonNegativeInteger(d.subtotal)||!isNonNegativeInteger(d.discount)||!isNonNegativeInteger(d.total)||!isNonNegativeInteger(d.paidAmount)||!isNonNegativeInteger(d.remainingAmount)||!Array.isArray(d.items)) {
        throw new FinanceCommandError('الفاتورة المسجلة تحتاج مراجعة.',true);
      }
      return {id:snapshot.id,invoiceNumber:d.invoiceNumber,customerId:typeof d.customerId==='string'?d.customerId:undefined,
        customerName:typeof d.customerName==='string'?d.customerName:'بدون عميل مسجل',customerPhone:typeof d.customerPhone==='string'?d.customerPhone:undefined,
        dueDate:observedDate(d.dueDate),invoiceDate:observedDate(d.invoiceDate),warehouseName:typeof d.warehouseName==='string'?d.warehouseName:'',
        items:d.items as InvoiceItem[],subtotal:d.subtotal,discount:d.discount,total:d.total,paidAmount:d.paidAmount,remainingAmount:d.remainingAmount,
        paymentMethod:d.paymentMethod==='transfer'||d.paymentMethod==='debt'?d.paymentMethod:'cash',note:typeof d.note==='string'?d.note:undefined,
        itemCount:d.items.length,status:d.status==='returned'?'returned':'posted',createdAt:observedDate(d.createdAt),...financeMetadata(d)};
    },
    async loadFinanceEvents(companyId:string):Promise<FinanceEvents>{
      const [payments,refunds,config]=await Promise.all([
        completeDocs(collection(db,...company(companyId),'payments')),
        completeDocs(collection(db,...company(companyId),'refunds')),
        getDocFromServer(doc(db,...company(companyId),'financeControl','config')),
      ]);
      if(config.metadata.fromCache||config.metadata.hasPendingWrites)throw new Error('Finance events require an up-to-date connection');
      const decode = (data:Record<string,unknown>):FinanceEvent=>{
        const createdAt=observedDate(data.createdAt);
        if(!createdAt||!isNonNegativeInteger(data.amount)||data.amount<=0)throw new Error('Incomplete payment history');
        return {amount:data.amount,method:data.financeVersion===2&&(data.method==='cash'||data.method==='transfer')?data.method:'unknown',createdAt};
      };
      return {payments:payments.map(x=>decode(x.data())),refunds:refunds.map(x=>decode(x.data())),
        activatedAt:config.exists()&&config.data().mode==='server-v2'?observedDate(config.data().activatedAt):undefined};
    },
    async role(companyId: string, userId: string): Promise<SalesRole> {
      const member = await getDocFromServer(doc(db, ...company(companyId), 'members', userId));
      return roleOf(member.data());
    },

    async access(companyId: string, userId: string) {
      const member = await getDocFromServer(doc(db, ...company(companyId), 'members', userId));
      return memberAccess(member.data());
    },

    async load(companyId: string, userId?: string, complete = false, browse?: SalesBrowseOptions) {
      const live = { requireLive: true, includeEditorNames: false };
      const access = userId ? await this.access(companyId, userId) : null;
      const canReadSales = !access || !!(access.permissions.sales || access.permissions.dashboard);
      const canReadInventory = !access || !!(access.permissions.inventory || access.permissions.sales || access.permissions.dashboard);
      if (complete && access && !canReadSales) throw new SalesValidationError('صلاحية التقارير غير متاحة.');
      const includes = (resource: SalesBrowseResource) => {
        if (complete) return true;
        if (browse?.only) return browse.only === resource;
        if (browse?.view === 'stock') return resource === 'stock' || resource === 'warehouses' || resource === 'products';
        if (browse?.view === 'new') return resource !== 'sales' && resource !== 'stock';
        if (browse?.view === 'invoices') return resource === 'sales';
        return true;
      };
      const afterId = typeof browse?.after === 'string' ? browse.after : undefined;
      const empty = { records: [], nextId: null };
      const salePage = async () => {
        const base = collection(db, ...company(companyId), 'sales');
        if (complete) return { docs: await completeDocs(base), next: null };
        if (browse?.exact) {
          const term = searchableText(browse.exact);
          const number = /^\d+$/.test(term) ? `INV-${term}` : term.toUpperCase();
          const matched = await boundedDirectSearch([
            exact('invoiceNumber', [number]),
            exact('customerName', term === 'بدون عميل مسجل' ? ['بدون عميل مسجل', 'زبون نقدي', 'بدون عميل'] : [term]),
          ], async (filter, max) => {
            const page = await getDocsFromServer(query(base, where(filter.field, 'in', filter.values), limit(max)));
            if (page.metadata.fromCache || page.metadata.hasPendingWrites) throw new Error('Direct search requires a current connection');
            return page.docs;
          }, row => row.id);
          return { docs: matched.records, next: null };
        }
        const cursor = typeof browse?.after === 'object' ? browse.after : undefined;
        const page = await getDocsFromServer(query(base, orderBy('createdAt', 'desc'), orderBy(documentId(), 'desc'),
          ...(cursor ? [startAfter(new Timestamp(cursor.seconds, cursor.nanoseconds), cursor.id)] : []), limit(50)));
        if (page.metadata.fromCache || page.metadata.hasPendingWrites) throw new SalesValidationError('لا يمكن تأكيد قائمة الفواتير دون اتصال حديث.');
        const last = page.docs[page.size - 1];
        const stamp = last?.data().createdAt;
        const next = page.size === 50 && Number.isInteger(stamp?.seconds) && Number.isInteger(stamp?.nanoseconds)
          ? { seconds: stamp.seconds as number, nanoseconds: stamp.nanoseconds as number, id: last.id } : null;
        return { docs: page.docs, next };
      };
      const stockPage = async () => {
        const base = collection(db, ...company(companyId), 'warehouseStock');
        if (complete) return { docs: await completeDocs(base), next: null };
        const page = await getDocsFromServer(query(base, orderBy(documentId()), ...(afterId ? [startAfter(afterId)] : []), limit(100)));
        if (page.metadata.fromCache || page.metadata.hasPendingWrites) throw new SalesValidationError('لا يمكن تأكيد قائمة المخزون دون اتصال حديث.');
        return { docs: page.docs, next: page.size === 100 ? page.docs[page.size - 1].id : null };
      };
      const [customersPage, warehousesPage, productsPage, stockResult, salesResult, sequence] = await Promise.all([
        includes('customers') && canReadSales ? (complete
          ? collectPages((after) => masterDataRepository().list(companyId, 'customers', after, live)).then((records) => ({ records, nextId: null }))
          : masterDataRepository().list(companyId, 'customers', afterId, live)) : Promise.resolve(empty),
        includes('warehouses') && canReadInventory ? (complete
          ? collectPages((after) => masterDataRepository().list(companyId, 'warehouses', after, live)).then((records) => ({ records, nextId: null }))
          : masterDataRepository().list(companyId, 'warehouses', afterId, live)) : Promise.resolve(empty),
        includes('products') && canReadInventory ? (complete
          ? collectPages((after) => productRepository().list(companyId, after, live)).then((records) => ({ records, nextId: null }))
          : productRepository().list(companyId, afterId, live)) : Promise.resolve(empty),
        includes('stock') && canReadInventory ? stockPage() : Promise.resolve({ docs: [], next: null }),
        includes('sales') && canReadSales ? salePage() : Promise.resolve({ docs: [], next: null }),
        (!browse || browse.view === 'new') && !browse?.only && canReadSales
          ? getDocFromServer(doc(db, ...company(companyId), 'sequences', 'sales')).catch(() => null) : Promise.resolve(null),
      ]);
      const stockDocs = stockResult.docs;
      const saleDocs = salesResult.docs;

      const stock: StockBalance[] = [];
      for (const item of stockDocs) {
        const data = item.data();
        if (
          typeof data.warehouseId === 'string' && typeof data.productId === 'string' &&
          typeof data.quantity === 'number' && Number.isSafeInteger(data.quantity)
        ) {
          stock.push({
            id: item.id,
            warehouseId: data.warehouseId,
            productId: data.productId,
            quantity: data.quantity,
          });
        } else if (complete) {
          throw new Error('Incomplete stock record; report unavailable');
        }
      }

      const sales: RecentSale[] = [];
      for (const item of saleDocs) {
        const data = item.data();
        if (
          typeof data.invoiceNumber !== 'string' ||
          !isNonNegativeInteger(data.total) ||
          !isNonNegativeInteger(data.paidAmount) ||
          !isNonNegativeInteger(data.remainingAmount)
        ) {
          if (complete) throw new Error('Incomplete invoice record; report unavailable');
          continue;
        }
        const createdAt = (data.createdAt ?? data.soldAt) as { toDate?: () => Date } | undefined;
        const dueDate = data.dueDate as { toDate?: () => Date } | undefined;
        const invoiceDate = data.invoiceDate as { toDate?: () => Date } | undefined;
        if (complete && (!['posted', 'returned', 'cancelled', 'draft'].includes(String(data.status))
          || (data.status === 'posted' && typeof createdAt?.toDate !== 'function'
              && typeof invoiceDate?.toDate !== 'function')
          || data.paidAmount + data.remainingAmount !== data.total)) {
          throw new Error('Incomplete accounting data; report unavailable');
        }
        const items: InvoiceItem[] = Array.isArray(data.items)
          ? data.items.flatMap((entry) => {
            if (!entry || typeof entry !== 'object') return [];
            const row = entry as Record<string, unknown>;
            if (
              typeof row.productName !== 'string' ||
              !isNonNegativeInteger(row.quantity) ||
              !isNonNegativeInteger(row.unitPrice) ||
              !isNonNegativeInteger(row.total)
            ) return [];
            return [{
              productId: typeof row.productId === 'string' ? row.productId : '',
              productName: row.productName,
              unit: typeof row.unit === 'string' ? row.unit : '',
              quantity: row.quantity,
              unitPrice: row.unitPrice,
              ...(isNonNegativeInteger(row.unitCost) ? { unitCost: row.unitCost } : {}),
              discount: isNonNegativeInteger(row.discount) ? row.discount : 0,
              total: row.total,
              warehouseId: typeof row.warehouseId === 'string' ? row.warehouseId : undefined,
              warehouseName: typeof row.warehouseName === 'string' ? row.warehouseName : undefined,
              itemType: resolveItemType(row),
            }];
          })
          : [];
        sales.push({
          id: item.id,
          invoiceNumber: data.invoiceNumber,
          customerId: typeof data.customerId === 'string' ? data.customerId : undefined,
          customerName: typeof data.customerId === 'string' && typeof data.customerName === 'string' ? data.customerName
            : 'بدون عميل مسجل',
          dueDate: typeof dueDate?.toDate === 'function' ? dueDate.toDate() : undefined,
          invoiceDate: typeof invoiceDate?.toDate === 'function' ? invoiceDate.toDate() : undefined,
          customerPhone: typeof data.customerPhone === 'string' ? data.customerPhone : undefined,
          warehouseName: (() => { const names=[...new Set(items.filter(i=>i.itemType!=='service').map(i=>i.warehouseName || warehousesPage.records.find(w=>w.id===i.warehouseId)?.values.name).filter(Boolean))]; return names.length>1?'مخازن متعددة':names[0] || (typeof data.warehouseName==='string'?data.warehouseName:''); })(),
          items,
          subtotal: isNonNegativeInteger(data.subtotal) ? data.subtotal : data.total,
          discount: isNonNegativeInteger(data.discount) ? data.discount : 0,
          total: data.total,
          paidAmount: data.paidAmount,
          remainingAmount: data.remainingAmount,
          paymentMethod: data.paymentMethod === 'transfer' || data.paymentMethod === 'debt'
            ? data.paymentMethod : 'cash',
          note: typeof data.note === 'string' ? data.note : undefined,
          itemCount: items.length,
          costComplete: Array.isArray(data.items) && data.items.length === items.length,
          status: data.status === 'returned' || data.status === 'cancelled' || data.status === 'draft' ? data.status : 'posted',
          createdAt: typeof createdAt?.toDate === 'function' ? createdAt.toDate() : undefined,
          ...financeMetadata(data),
        });
      }

      if (complete) sales.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
      return {
        role: access?.role ?? null,
        permissions: access?.permissions,
        customers: customersPage.records.filter((record) => !record.incomplete && record.values.status === 'active'),
        warehouses: warehousesPage.records.filter((record) => !record.incomplete && record.values.status === 'active'),
        products: complete ? productsPage.records : productsPage.records.filter((record) => record.input.status === 'active'),
        stock,
        sales,
        cursors: { customers: customersPage.nextId, warehouses: warehousesPage.nextId, products: productsPage.nextId,
          stock: stockResult.next, sales: salesResult.next } as SalesBrowseCursors,
        nextInvoiceNumber: (() => {
          const last = sequence?.exists() ? sequence.data().lastNumber : 999;
          return Number.isSafeInteger(last) && last >= 999 ? `INV-${last + 1}` : null;
        })(),
      };
    },

    // Read a selected product's complete stock separately. Browsing a limited
    // inventory page must never imply an absent balance is actually zero.
    async stockForProduct(companyId: string, productId: string): Promise<StockBalance[]> {
      const base = collection(db, ...company(companyId), 'warehouseStock');
      const page = await getDocsFromServer(query(base, where('productId', '==', productId), limit(501)));
      if (page.metadata.fromCache || page.metadata.hasPendingWrites) throw new SalesValidationError('لا يمكن تأكيد رصيد الصنف دون اتصال حديث.');
      if (page.size > 500) throw new SalesValidationError('أرصدة هذا الصنف كثيرة جداً. اختر المخزن وتحقق من الرصيد.');
      return page.docs.map(item => {
        const data = item.data();
        if (typeof data.warehouseId !== 'string' || typeof data.quantity !== 'number' || !Number.isSafeInteger(data.quantity)) {
          throw new SalesValidationError('رصيد الصنف غير مكتمل. حدّث البيانات قبل البيع.');
        }
        return { id: item.id, productId, warehouseId: data.warehouseId, quantity: data.quantity };
      });
    },
    async addStock(
      companyId: string,
      userId: string,
      input: { warehouseId: string; productId: string; quantity: number; requestId?:string },
    ): Promise<number> {
      if(await this.financeMode(companyId)==='server-v2') {
        const result=await executeFinanceCommand<{quantity:number}>({companyId,requestId:input.requestId??this.newFinanceRequestId(companyId),kind:'stock',warehouseId:input.warehouseId,productId:input.productId,quantity:input.quantity});
        return result.quantity;
      }
      if (!input.warehouseId || !input.productId) {
        throw new SalesValidationError('اختر المخزن والمنتج أولاً.');
      }
      if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
        throw new SalesValidationError('أدخل كمية صحيحة أكبر من صفر.');
      }
      const memberRef = doc(db, ...company(companyId), 'members', userId);
      const warehouseRef = doc(db, ...company(companyId), 'warehouses', input.warehouseId);
      const productRef = doc(db, ...company(companyId), 'products', input.productId);
      const stockRef = doc(
        db, ...company(companyId), 'warehouseStock', stockId(input.warehouseId, input.productId),
      );
      const movementRef = doc(collection(db, ...company(companyId), 'inventoryMovements'));

      return runTransaction(db, async (transaction) => {
        const [member, warehouse, product, stock] = await Promise.all([
          transaction.get(memberRef),
          transaction.get(warehouseRef),
          transaction.get(productRef),
          transaction.get(stockRef),
        ]);
        if (!canManageStock(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح إدخال المخزون.');
        }
        if (!warehouse.exists() || warehouse.data().status !== 'active') {
          throw new SalesValidationError('المخزن المختار غير متاح.');
        }
        if (!product.exists() || product.data().status !== 'active') {
          throw new SalesValidationError('المنتج المختار غير متاح.');
        }
        if (resolveItemType(product.data()) === 'service') {
          throw new SalesValidationError('الخدمات بدون مخزون ولا يمكن إدخال كمية لها.');
        }
        const current = stock.exists() ? stock.data().quantity : 0;
        if (typeof current !== 'number' || !Number.isSafeInteger(current)) throw new Error('Invalid stock balance');
        const next = current + input.quantity;
        if (!Number.isSafeInteger(next)) throw new SalesValidationError('الكمية كبيرة جداً.');
        transaction.set(stockRef, {
          warehouseId: input.warehouseId,
          productId: input.productId,
          quantity: next,
          updatedAt: serverTimestamp(),
        });
        transaction.set(movementRef, {
          productId: input.productId,
          warehouseId: input.warehouseId,
          type: 'adjustment',
          quantity: input.quantity,
          referenceType: 'adjustment',
          note: 'إدخال كمية مخزون',
          createdBy: userId,
          createdAt: serverTimestamp(),
        });
        return next;
      });
    },

    async createSale(
      companyId: string,
      userId: string,
      input: CreateSaleInput,
      options?: { fixedSaleId?: string; requestId?:string; createdByName?: string; customerName?: string;
        warehouseName?: string; itemsSnapshot?: InvoiceItem[]; total?: number },
    ): Promise<SavedInvoice> {
      if (browserOffline()) throw new SalesValidationError('الاتصال غير متاح. لم يتم ترحيل الفاتورة. احتفظ بالمسودة وأعد المحاولة عند الاتصال.');
      const mode=await this.financeMode(companyId);
      if(mode==='server-v2') {
        const requestId=options?.requestId??options?.fixedSaleId??this.newFinanceRequestId(companyId);
        if(input.allowStockOverride&&!input.stockOverrideReason?.trim())throw new SalesValidationError('اكتب سبب تجاوز المخزون بعد موافقة المدير.');
        const result=await executeFinanceCommand<{saleId:string}>({companyId,requestId,kind:'sale',warehouseId:input.warehouseId,
          customerId:input.customerId,items:input.items.filter(i=>i.quantity>0),discount:input.discount,paidAmount:input.paidAmount,
          invoiceDate:baghdadDateKey(input.invoiceDate??new Date()),dueDate:input.dueDate?baghdadDateKey(input.dueDate):undefined,
          paymentMethod:input.paymentMethod??'cash',note:input.note,stockOverrideReason:input.allowStockOverride?input.stockOverrideReason:undefined});
        const invoice=await this.confirmedFinanceSale(companyId,result.saleId);
        await acknowledgeFinanceRequest(companyId,result.saleId);
        return invoice;
      }
      // A transport failure may happen after a commit. Never invent a second
      // queue entry; callers should reuse the same request ID and reconcile.
      return this.postSale(companyId,userId,input,options?.fixedSaleId??options?.requestId);
    },

    async queueSale(
      companyId: string, userId: string, input: CreateSaleInput,
      options?: { createdByName?: string; customerName?: string; warehouseName?: string;
        itemsSnapshot?: InvoiceItem[]; total?: number },
    ): Promise<SavedInvoice> {
      const ref = doc(collection(db, ...company(companyId), 'pendingSales'));
      const tempNumber = `TMP-${ref.id.slice(0, 6).toUpperCase()}`;
      const invoiceDate = parseBaghdadDate(baghdadDateKey(input.invoiceDate ?? new Date()))!;
      const items = input.items.filter((item) => item.quantity > 0);
      if (browserOffline()) throw new SalesValidationError('الاتصال غير متاح. لم يتم حفظ المسودة بالخادم.');
      if (await this.financeMode(companyId)!=='legacy') throw new SalesValidationError('الترحيل الآمن يحتاج اتصالاً بالخادم.');
      // A queue document is not a posted invoice. Only report an acknowledged draft.
      await setDoc(ref, {
        status: 'pending',
        tempNumber,
        warehouseId: input.warehouseId,
        warehouseName: options?.warehouseName ?? '',
        ...(input.customerId ? { customerId: input.customerId } : {}),
        customerName: options?.customerName ?? 'بدون عميل مسجل',
        items,
        itemsSnapshot: options?.itemsSnapshot ?? [],
        discount: input.discount,
        paidAmount: input.paidAmount,
        ...(input.allowStockOverride ? { allowStockOverride: true } : {}),
        total: options?.total ?? 0,
        ...(input.dueDate ? { dueDateMs: input.dueDate.getTime() } : {}),
        invoiceDateMs: invoiceDate.getTime(),
        paymentMethod: input.paymentMethod ?? 'cash',
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        createdBy: userId,
        createdByName: options?.createdByName ?? '',
        clientCreatedAt: Date.now(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const snapshot = options?.itemsSnapshot ?? [];
      const subtotal = snapshot.reduce((sum, item) => sum + item.total, 0);
      const total = options?.total ?? Math.max(0, subtotal - input.discount);
      return {
        id: ref.id, invoiceNumber: tempNumber, customerId: input.customerId,
        customerName: options?.customerName ?? 'بدون عميل مسجل',
        dueDate: input.dueDate, invoiceDate, warehouseName: options?.warehouseName ?? '',
        items: snapshot, subtotal, discount: input.discount, total,
        paidAmount: Math.min(input.paidAmount, total), remainingAmount: Math.max(0, total - input.paidAmount),
        paymentMethod: input.paymentMethod ?? 'cash', note: input.note?.trim() || undefined,
        itemCount: items.length, status: 'draft', createdAt: new Date(), queuedOffline: true,
      };
    },

    async postSale(
      companyId: string,
      userId: string,
      input: CreateSaleInput,
      fixedSaleId?: string,
    ): Promise<SavedInvoice> {
      if(await this.financeMode(companyId)!=='legacy')throw new SalesValidationError('استخدم أمر الترحيل الآمن.');
      if (!input.warehouseId) throw new SalesValidationError('اختر المخزن أولاً.');
      const items = input.items.filter((item) => item.quantity > 0);
      if (items.length === 0) throw new SalesValidationError('أضف منتجاً واحداً على الأقل إلى الفاتورة.');
      if (items.length > 50) throw new SalesValidationError('عدد أصناف الفاتورة كبير جداً.');
      for (const item of items) {
        if (!item.productId || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
          throw new SalesValidationError('كميات الفاتورة يجب أن تكون أعداداً صحيحة أكبر من صفر.');
        }
        if (item.unitPrice !== undefined) requireAmount(item.unitPrice, 'سعر السطر');
        if (item.discount !== undefined) requireAmount(item.discount, 'خصم السطر');
      }
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        throw new SalesValidationError('المنتج مكرر في الفاتورة.');
      }
      const invoiceDiscount = requireAmount(input.discount, 'الخصم');
      const paymentMethod: PaymentMethod = input.paymentMethod ?? 'cash';
      if (!['cash', 'transfer', 'debt'].includes(paymentMethod)) {
        throw new SalesValidationError('طريقة الدفع غير صحيحة.');
      }
      const note = (input.note ?? '').trim();
      if (note.length > 500) throw new SalesValidationError('ملاحظة الفاتورة طويلة جداً.');
      const paidAmount = requireAmount(input.paidAmount, 'المبلغ المدفوع');
      const invoiceDate = parseBaghdadDate(baghdadDateKey(input.invoiceDate ?? new Date()))!;

      const memberRef = doc(db, ...company(companyId), 'members', userId);
      const warehouseRef = doc(db, ...company(companyId), 'warehouses', input.warehouseId);
      const customerRef = input.customerId
        ? doc(db, ...company(companyId), 'customers', input.customerId)
        : null;
      const sequenceRef = doc(db, ...company(companyId), 'sequences', 'sales');
      const saleRef = fixedSaleId
        ? doc(db, ...company(companyId), 'sales', fixedSaleId)
        : doc(collection(db, ...company(companyId), 'sales'));
      const productRefs = items.map((item) => doc(db, ...company(companyId), 'products', item.productId));
      const stockRefs = items.map((item) => doc(
        db, ...company(companyId), 'warehouseStock',
        stockId(item.warehouseId || input.warehouseId, item.productId),
      ));
      const movementRefs = items.map(() => doc(collection(db, ...company(companyId), 'inventoryMovements')));

      return runTransaction(db, async (transaction) => {
        const [member, warehouse, customer, sequence, existing, ...rest] = await Promise.all([
          transaction.get(memberRef),
          transaction.get(warehouseRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
          transaction.get(sequenceRef),
          transaction.get(saleRef),
          ...productRefs.map((ref) => transaction.get(ref)),
          ...stockRefs.map((ref) => transaction.get(ref)),
        ]);
        const products = rest.slice(0, items.length);
        const stocks = rest.slice(items.length);

        if (!canSell(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح إنشاء فواتير البيع.');
        }
        if (existing.exists()) throw new FinanceCommandError('رقم الفاتورة موجود بالفعل. لا تنشئ نسخة جديدة؛ تحقق من الفواتير المسجلة.',true);
        if (!warehouse.exists() || warehouse.data().status !== 'active') {
          throw new SalesValidationError('المخزن المختار غير متاح.');
        }
        if (customerRef && (!customer?.exists() || customer.data().status !== 'active')) {
          throw new SalesValidationError('العميل المختار غير متاح.');
        }

        const saleItems = items.map((item, index) => {
          const product = products[index];
          const stock = stocks[index];
          if (!product.exists() || product.data().status !== 'active') {
            throw new SalesValidationError('أحد المنتجات المختارة غير متاح.');
          }
          const data = product.data();
          if (typeof data.name !== 'string' || !data.name.trim() || !isNonNegativeInteger(data.salePrice)) {
            throw new SalesValidationError(`سعر بيع «${String(data.name ?? 'المنتج')}» غير مضبوط.`);
          }
          const isService = resolveItemType(data) === 'service';
          const available = stock.exists() ? stock.data().quantity : 0;
          if (!(typeof available === 'number' && Number.isSafeInteger(available))) {
            throw new Error('Invalid stock balance');
          }
          const memberRole = memberAccess(member.data()).role;
          const overrideApproved = input.allowStockOverride === true
            && (memberRole === 'owner' || memberRole === 'admin');
          if (!isService && available < item.quantity && !overrideApproved) {
            throw new StockConflictError(
              `المخزون غير كافٍ لمنتج «${data.name}»: المتاح ${available} والمطلوب ${item.quantity}.`,
              String(data.name), item.quantity, available,
            );
          }
          const unitPrice = item.unitPrice ?? data.salePrice;
          const unitCost = snapshotUnitCost(data.purchasePrice);
          const gross = unitPrice * item.quantity;
          const lineDiscount = item.discount ?? 0;
          if (!Number.isSafeInteger(gross)) throw new SalesValidationError('إجمالي الفاتورة كبير جداً.');
          if (lineDiscount > gross) {
            throw new SalesValidationError(`خصم سطر «${data.name}» أكبر من مبلغ السطر.`);
          }
          const total = gross - lineDiscount;
          return {
            productId: item.productId,
            warehouseId: item.warehouseId || input.warehouseId,
            itemType: isService ? 'service' as const : 'product' as const,
            productName: data.name,
            unit: typeof data.unit === 'string' ? data.unit : '',
            quantity: item.quantity,
            unitPrice,
            ...(unitCost === undefined ? {} : { unitCost }),
            discount: lineDiscount,
            gross,
            total,
            available,
            isService,
            stockOverride: !isService && available < item.quantity,
          };
        });

        const subtotal = saleItems.reduce((sum, item) => sum + item.gross, 0);
        const discount = invoiceDiscount
          + saleItems.reduce((sum, item) => sum + item.discount, 0);
        if (!Number.isSafeInteger(subtotal) || !Number.isSafeInteger(discount)) {
          throw new SalesValidationError('إجمالي الفاتورة كبير جداً.');
        }
        if (discount > subtotal) throw new SalesValidationError('الخصم أكبر من إجمالي الفاتورة.');
        const total = subtotal - discount;
        if(paidAmount>total)throw new SalesValidationError('المبلغ المدفوع أكبر من إجمالي الفاتورة.');
        const paidPortion = paidAmount;
        const remainingAmount = total - paidPortion;
        if (remainingAmount > 0 && !input.customerId) {
          throw new SalesValidationError('البيع الآجل يحتاج اختيار عميل.');
        }
        if (paymentMethod === 'debt' && paidAmount > 0) {
          throw new SalesValidationError('طريقة «دين» تعني الواصل صفراً. اختر نقدي أو تحويل للواصل الجزئي.');
        }

        const previous = sequence.exists() ? sequence.data().lastNumber : 999;
        if (!Number.isSafeInteger(previous) || previous < 999 || previous >= Number.MAX_SAFE_INTEGER) {
          throw new Error('Invalid sales numbering sequence');
        }
        const next = previous + 1;
        const invoiceNumber = `INV-${next}`;
        const customerName = customer?.exists() && typeof customer.data().name === 'string'
          ? customer.data().name
          : 'بدون عميل مسجل';
        const customerPhone = customer?.exists() && typeof customer.data().phoneNumber === 'string'
          ? customer.data().phoneNumber
          : undefined;
        const warehouseName = typeof warehouse.data().name === 'string' ? warehouse.data().name : '';

        transaction.set(sequenceRef, { lastNumber: next, saleId: saleRef.id });
        transaction.set(saleRef, {
          companyId,
          invoiceNumber,
          ...(input.customerId ? { customerId: input.customerId } : {}),
          customerName,
          ...(customerPhone ? { customerPhone } : {}),
          ...(remainingAmount > 0 && input.dueDate
            ? { dueDate: Timestamp.fromDate(input.dueDate) } : {}),
          invoiceDate: Timestamp.fromDate(invoiceDate),
          warehouseId: input.warehouseId,
          warehouseName,
          status: 'posted',
          items: saleItems.map(({ available: _a, isService: _s, gross: _g, ...item }) => item),
          subtotal,
          discount,
          total,
          paidAmount: paidPortion,
          remainingAmount,
          paymentMethod,
          ...(note ? { note } : {}),
          ...(saleItems.some((item) => item.stockOverride)
            ? {
              stockOverrideApproved: true,
              stockOverrideBy: String(member.data()?.displayName ?? userId),
              ...(input.stockOverrideReason?.trim()?{stockOverrideReason:input.stockOverrideReason.trim().slice(0,300)}:{}),
            }
            : {}),
          cashAmount: paidPortion,
          creditAmount: remainingAmount,
          createdBy: userId,
          soldAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        saleItems.forEach((item, index) => {
          if (item.isService) return; // services never deduct stock
          transaction.set(stockRefs[index], {
            warehouseId: item.warehouseId,
            productId: item.productId,
            quantity: item.available - item.quantity,
            updatedAt: serverTimestamp(),
          });
          transaction.set(movementRefs[index], {
            productId: item.productId,
            warehouseId: item.warehouseId,
            type: 'sale',
            quantity: -item.quantity,
            referenceId: saleRef.id,
            referenceType: 'sale',
            note: item.stockOverride
              ? `فاتورة ${invoiceNumber} — بموافقة المالك/المدير رغم نقص المخزون`
              : `فاتورة ${invoiceNumber}`,
            createdBy: userId,
            createdAt: serverTimestamp(),
          });
        });

        return {
          id: saleRef.id,
          invoiceNumber,
          customerId: input.customerId,
          customerName,
          customerPhone,
          dueDate: remainingAmount > 0 ? input.dueDate : undefined,
          invoiceDate,
          warehouseName,
          items: saleItems.map(({ available: _a, isService: _s, gross: _g, ...item }) => item),
          subtotal,
          discount,
          total,
          paidAmount: paidPortion,
          remainingAmount,
          paymentMethod,
          note: note || undefined,
          itemCount: saleItems.length,
          status: 'posted',
          createdAt: new Date(),
        };
      });
    },
    async loadPending(companyId: string): Promise<PendingSale[]> {
      const snapshot = await getDocsFromServer(query(
        collection(db, ...company(companyId), 'pendingSales'),
        orderBy('clientCreatedAt', 'asc'), limit(50),
      ));
      return snapshot.docs.map((entry) => {
        const data = entry.data();
        return {
          id: entry.id,
          tempNumber: String(data.tempNumber ?? entry.id),
          status: data.status as PendingSale['status'],
          customerName: String(data.customerName ?? ''),
          createdByName: String(data.createdByName ?? ''),
          total: isNonNegativeInteger(data.total) ? data.total : 0,
          clientCreatedAt: typeof data.clientCreatedAt === 'number' ? data.clientCreatedAt : 0,
          invoiceNumber: typeof data.invoiceNumber === 'string' ? data.invoiceNumber : undefined,
          conflictMessage: typeof data.conflictMessage === 'string' ? data.conflictMessage : undefined,
          conflictProduct: typeof data.conflictProduct === 'string' ? data.conflictProduct : undefined,
          conflictRequested: isNonNegativeInteger(data.conflictRequested) ? data.conflictRequested : undefined,
          conflictAvailable: isNonNegativeInteger(data.conflictAvailable) ? data.conflictAvailable : undefined,
        };
      }).filter((entry) => entry.status === 'pending' || entry.status === 'conflict');
    },

    // Post queued offline invoices in creation order. First invoice wins the
    // server stock; a later one that no longer fits becomes a visible
    // conflict for the manager instead of negative stock or silent loss.
    // Sale document id equals the pending id, so retries never duplicate.
    async processPending(companyId: string, userId: string, options?: { saleId?: string; includePayments?: boolean }): Promise<void> {
      // No automatic startup mutations. Explicit review is required, and
      // reconciling one invoice never writes any other invoices/payments.
      if (!options?.saleId && !options?.includePayments) throw new SalesValidationError('اختر معاملة قديمة محددة للمراجعة.');
      if (browserOffline() || await this.financeMode(companyId)!=='legacy') throw new SalesValidationError('المعاملات القديمة تتطلب اتصالاً ونظاماً مالياً قديماً؛ راجع الإدارة.');
      const access = await this.access(companyId, userId);
      if (access.role !== 'owner' && access.role !== 'admin') throw new SalesValidationError('مراجعة المعاملات القديمة تحتاج صلاحية المدير.');
      const entries = options.saleId
        ? [await getDocFromServer(doc(db, ...company(companyId), 'pendingSales', options.saleId))]
        : [];
      for (const entry of entries) {
        if (!entry.exists() || !['pending','conflict'].includes(entry.data()?.status)) throw new SalesValidationError('الفاتورة المعلقة غير متاحة.');
        const data = entry.data();
        const pendingRef = doc(db, ...company(companyId), 'pendingSales', entry.id);
        const existing = await getDocFromServer(
          doc(db, ...company(companyId), 'sales', entry.id),
        );
        if (existing.exists()) {
          await updateDoc(pendingRef, {
            status: 'posted',
            invoiceNumber: String(existing.data().invoiceNumber ?? ''),
            updatedAt: serverTimestamp(),
          });
          continue;
        }
        try {
          const posted = await this.postSale(companyId, userId, {
            warehouseId: String(data.warehouseId ?? ''),
            customerId: typeof data.customerId === 'string' ? data.customerId : undefined,
            items: Array.isArray(data.items) ? data.items : [],
            discount: isNonNegativeInteger(data.discount) ? data.discount : 0,
            paidAmount: isNonNegativeInteger(data.paidAmount) ? data.paidAmount : 0,
            allowStockOverride: data.allowStockOverride === true,
            paymentMethod: data.paymentMethod === 'transfer' || data.paymentMethod === 'debt'
              ? data.paymentMethod : 'cash',
            note: typeof data.note === 'string' ? data.note : undefined,
            dueDate: typeof data.dueDateMs === 'number' ? new Date(data.dueDateMs) : undefined,
            invoiceDate: typeof data.invoiceDateMs === 'number' ? new Date(data.invoiceDateMs)
              : typeof data.clientCreatedAt === 'number' ? new Date(data.clientCreatedAt) : undefined,
          }, entry.id);
          await updateDoc(pendingRef, {
            status: 'posted', invoiceNumber: posted.invoiceNumber,
            updatedAt: serverTimestamp(),
          });
        } catch (error) {
          if (isOfflineError(error)) return; // still offline: keep queue order
          const raced=await getDocFromServer(doc(db,...company(companyId),'sales',entry.id));
          if(raced.exists()){await updateDoc(pendingRef,{status:'posted',invoiceNumber:String(raced.data().invoiceNumber??''),updatedAt:serverTimestamp()});continue;}
          const conflict = error instanceof StockConflictError ? error : null;
          await updateDoc(pendingRef, {
            status: 'conflict',
            conflictMessage: error instanceof Error ? error.message : 'تعذر ترحيل الفاتورة.',
            ...(conflict ? {
              conflictProduct: conflict.productName,
              conflictRequested: conflict.requested,
              conflictAvailable: conflict.available,
            } : {}),
            updatedAt: serverTimestamp(),
          });
        }
      }
      // Payments are a separate reviewed reconciliation, never part of a sale retry.
      if (!options.includePayments || options.saleId) return;
      const payments = await getDocsFromServer(query(
        collection(db, ...company(companyId), 'pendingPayments'),
        where('status', '==', 'pending'), orderBy('clientCreatedAt', 'asc'), limit(20),
      ));
      for (const entry of payments.docs) {
        const data = entry.data();
        const ref = doc(db, ...company(companyId), 'pendingPayments', entry.id);
        try {
          await this.postPayment(
            companyId, userId, String(data.saleId ?? ''),
            isNonNegativeInteger(data.amount) ? data.amount : 0, entry.id,
          );
          await updateDoc(ref, { status: 'posted', updatedAt: serverTimestamp() });
        } catch (error) {
          if (isOfflineError(error)) return;
          await updateDoc(ref, {
            status: 'conflict',
            conflictMessage: error instanceof Error ? error.message : 'تعذر تسجيل الدفعة.',
            updatedAt: serverTimestamp(),
          });
        }
      }
    },

    async cancelPending(companyId: string, pendingId: string): Promise<void> {
      if (await this.financeMode(companyId)!=='legacy') throw new SalesValidationError('المعاملات القديمة مقفلة بعد التفعيل؛ راجع الإدارة.');
      await updateDoc(doc(db, ...company(companyId), 'pendingSales', pendingId), {
        status: 'cancelled', updatedAt: serverTimestamp(),
      });
    },

    async retryPending(companyId: string, pendingId: string): Promise<void> {
      if (await this.financeMode(companyId)!=='legacy') throw new SalesValidationError('المعاملات القديمة مقفلة بعد التفعيل؛ راجع الإدارة.');
      await updateDoc(doc(db, ...company(companyId), 'pendingSales', pendingId), {
        status: 'pending', updatedAt: serverTimestamp(),
      });
    },

    async setDueDate(
      companyId: string, userId: string, saleId: string, dueDate: Date | null, requestId?:string,
    ): Promise<void> {
      if(await this.financeMode(companyId)==='server-v2'){await executeFinanceCommand({companyId,requestId:requestId??this.newFinanceRequestId(companyId),kind:'dueDate',saleId,dueDate:dueDate?baghdadDateKey(dueDate):null});return;}
      void userId; // permission enforced by Firestore rules (canSell)
      await updateDoc(doc(db, ...company(companyId), 'sales', saleId), {
        dueDate: dueDate ? Timestamp.fromDate(dueDate) : deleteField(),
        updatedAt: serverTimestamp(),
      });
    },

    async loadExpenses(companyId: string, complete = false): Promise<ExpenseRecord[]> {
      const base = collection(db, ...company(companyId), 'expenses');
      const docs = complete ? await completeDocs(base) : (await getDocsFromServer(query(
        base, orderBy('createdAt', 'desc'), limit(100),
      ))).docs;
      const records = docs.flatMap((item): ExpenseRecord[] => {
        const data = item.data();
        if (typeof data.title !== 'string' || !isNonNegativeInteger(data.amount)) {
          if (complete) throw new Error('Incomplete expense record; report unavailable');
          return [];
        }
        const createdAt = data.createdAt as { toDate?: () => Date } | undefined;
        const startDate = data.startDate as { toDate?: () => Date } | undefined;
        const occurrenceDate = data.occurrenceDate as { toDate?: () => Date } | undefined;
        const recurrence = data.recurrence === 'daily' || data.recurrence === 'weekly'
          || data.recurrence === 'monthly' || data.recurrence === 'yearly'
          || data.recurrence === 'custom' ? data.recurrence : 'once';
        return [{
          id: item.id,
          title: data.title,
          amount: data.amount,
          category: typeof data.category === 'string' ? data.category : 'عام',
          note: typeof data.note === 'string' ? data.note : '',
          createdAt: typeof occurrenceDate?.toDate === 'function' ? occurrenceDate.toDate()
            : typeof createdAt?.toDate === 'function' ? createdAt.toDate() : undefined,
          recurrence,
          intervalDays: isNonNegativeInteger(data.intervalDays) ? data.intervalDays : undefined,
          startDate: typeof startDate?.toDate === 'function' ? startDate.toDate() : undefined,
          occurrenceDate: typeof occurrenceDate?.toDate === 'function' ? occurrenceDate.toDate() : undefined,
          recurringFrom: typeof data.recurringFrom === 'string' ? data.recurringFrom : undefined,
        }];
      });
      return complete ? records.sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0)) : records;
    },

    async addExpense(
      companyId: string, userId: string,
      input: { title: string; amount: number; category: string; note?: string;
        recurrence?: ExpenseRecurrence; intervalDays?: number; startDate?: Date },
    ): Promise<ExpenseRecord> {
      const title = input.title.trim();
      if (!title) throw new SalesValidationError('أدخل عنوان المصروف.');
      if (!isNonNegativeInteger(input.amount) || input.amount <= 0) {
        throw new SalesValidationError('أدخل مبلغ مصروف صحيحاً أكبر من صفر.');
      }
      const member = await getDocFromServer(
        doc(db, ...company(companyId), 'members', userId),
      );
      const { role, permissions } = memberAccess(member.data());
      if (role !== 'owner' && role !== 'admin' && !permissions.expenses) {
        throw new SalesValidationError('صلاحيتك لا تتيح تسجيل المصروفات.');
      }
      if(browserOffline())throw new SalesValidationError('الاتصال غير متاح ولم يتم تسجيل المصروف.');
      const recurrence = input.recurrence ?? 'once';
      const intervalDays = recurrence === 'custom' ? input.intervalDays : undefined;
      if (recurrence === 'custom' && (!intervalDays || !Number.isSafeInteger(intervalDays) || intervalDays < 1)) {
        throw new SalesValidationError('أدخل عدد أيام التكرار المخصص (1 أو أكثر).');
      }
      const startDate = input.startDate ?? new Date();
      const expenseRef = doc(collection(db, ...company(companyId), 'expenses'));
      const record: ExpenseRecord = {
        id: expenseRef.id,
        title,
        amount: input.amount,
        category: input.category.trim() || 'عام',
        note: (input.note ?? '').trim(),
        createdAt: new Date(),
        recurrence,
        intervalDays,
        startDate: recurrence === 'once' ? undefined : startDate,
        occurrenceDate: startDate,
      };
      await setDoc(expenseRef, {
        title: record.title,
        amount: record.amount,
        category: record.category,
        note: record.note,
        recurrence,
        ...(intervalDays ? { intervalDays } : {}),
        ...(recurrence !== 'once' ? { startDate: Timestamp.fromDate(startDate) } : {}),
        occurrenceDate: Timestamp.fromDate(startDate),
        createdBy: userId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      // Return the saved record so the screen updates totals immediately,
      // instead of lagging one reload behind the server query.
      return record;
    },

    // Edit an existing expense, e.g. set its period (يومية/شهرية/سنوية)
    // after it was saved, so the net-profit share becomes correct.
    async updateExpense(
      companyId: string, userId: string, expenseId: string,
      input: { title: string; amount: number; category: string; note?: string;
        recurrence?: ExpenseRecurrence; intervalDays?: number; startDate?: Date },
    ): Promise<ExpenseRecord> {
      const title = input.title.trim();
      if (!title) throw new SalesValidationError('أدخل عنوان المصروف.');
      if (!isNonNegativeInteger(input.amount) || input.amount <= 0) {
        throw new SalesValidationError('أدخل مبلغ مصروف صحيحاً أكبر من صفر.');
      }
      const member = await getDocFromServer(
        doc(db, ...company(companyId), 'members', userId),
      );
      const { role, permissions } = memberAccess(member.data());
      if (role !== 'owner' && role !== 'admin' && !permissions.expenses) {
        throw new SalesValidationError('صلاحيتك لا تتيح تعديل المصروفات.');
      }
      const recurrence = input.recurrence ?? 'once';
      const intervalDays = recurrence === 'custom' ? input.intervalDays : undefined;
      if (recurrence === 'custom' && (!intervalDays || !Number.isSafeInteger(intervalDays) || intervalDays < 1)) {
        throw new SalesValidationError('أدخل عدد أيام التكرار المخصص (1 أو أكثر).');
      }
      const startDate = input.startDate ?? new Date();
      const record: ExpenseRecord = {
        id: expenseId,
        title,
        amount: input.amount,
        category: input.category.trim() || 'عام',
        note: (input.note ?? '').trim(),
        createdAt: startDate,
        recurrence,
        intervalDays,
        startDate: recurrence === 'once' ? undefined : startDate,
        occurrenceDate: startDate,
      };
      await updateDoc(doc(db, ...company(companyId), 'expenses', expenseId), {
        title: record.title,
        amount: record.amount,
        category: record.category,
        note: record.note,
        recurrence,
        intervalDays: intervalDays ?? deleteField(),
        startDate: recurrence === 'once' ? deleteField() : Timestamp.fromDate(startDate),
        updatedAt: serverTimestamp(),
      });
      return record;
    },

    /** Review one recurring expense template and only then confirm a bounded
      * set of due, deterministic occurrence IDs. No writes on navigation. */
    async previewRecurringExpense(companyId: string, templateId: string): Promise<RecurrencePlan> {
      const base = collection(db, ...company(companyId), 'expenses');
      const [template, known] = await Promise.all([
        getDocFromServer(doc(base, templateId)),
        getDocsFromServer(query(base, where('recurringFrom','==',templateId))),
      ]);
      if (template.metadata.fromCache || template.metadata.hasPendingWrites || known.metadata.fromCache || known.metadata.hasPendingWrites)
        throw new SalesValidationError('يلزم اتصال مباشر لمراجعة المصروف المتكرر.');
      return planRecurringExpense(decodeRecurrence(templateId,template.data()), new Set(known.docs.map(row=>row.id)));
    },
    async confirmRecurringExpense(companyId:string,userId:string,plan:RecurrencePlan):Promise<number>{
      if(!plan.pending.length||plan.pending.length>60)throw new SalesValidationError('لا توجد دفعة مستحقة مؤكدة.');
      const base=collection(db,...company(companyId),'expenses');
      return runTransaction(db,async tx=>{
        const template=decodeRecurrence(plan.template.id,(await tx.get(doc(base,plan.template.id))).data());
        if(recurrenceFingerprint(template)!==recurrenceFingerprint(plan.template))throw new SalesValidationError('تغيّر المصروف؛ راجعه من جديد.');
        const steps=new Set<number>(),today=baghdadDateKey(new Date());
        for(const row of plan.pending){
          if(!Number.isSafeInteger(row.step)||row.step<1||row.step>10000||steps.has(row.step))throw new SalesValidationError('خطة التكرار غير صالحة.');
          steps.add(row.step);
          const date=baghdadDateKey(nextExpenseDue(template.startDate,template.recurrence,template.intervalDays??0,row.step));
          if(date!==row.date||date>today||row.id!==template.id+'_'+date.replace(/-/g,''))throw new SalesValidationError('تاريخ التكرار أو معرّفه غير صالح.');
        }
        const refs=plan.pending.map(row=>doc(base,row.id));
        const old=await Promise.all(refs.map(ref=>tx.get(ref)));
        let count=0;
        plan.pending.forEach((row,index)=>{
          if(old[index].exists())return;
          tx.set(refs[index],{title:template.title,amount:template.amount,category:template.category,note:template.note,recurrence:'once',
            recurringFrom:template.id,occurrenceDate:Timestamp.fromDate(parseBaghdadDate(row.date)!),createdBy:userId,
            createdAt:serverTimestamp(),updatedAt:serverTimestamp()});
          count++;
        });
        return count;
      });
    },

    async receivePayment(
      companyId: string, userId: string, saleId: string, amount: number,
      method:Tender='cash', requestId?:string,
    ): Promise<'posted' | 'queued'> {
      if (!isNonNegativeInteger(amount) || amount <= 0) throw new SalesValidationError('أدخل مبلغ دفعة صحيحاً أكبر من صفر.');
      if (browserOffline()) throw new SalesValidationError('الاتصال غير متاح. لم يتم ترحيل الدفعة.');
      if(await this.financeMode(companyId)==='server-v2'){
        await executeFinanceCommand({companyId,requestId:requestId??this.newFinanceRequestId(companyId),kind:'collect',saleId,amount,method});return 'posted';
      }
      await this.postPayment(companyId,userId,saleId,amount,requestId,method);
      return 'posted';
    },

    async postPayment(
      companyId: string, userId: string, saleId: string, amount: number,
      fixedPaymentId?: string, method:Tender='cash',
    ): Promise<void> {
      if(await this.financeMode(companyId)!=='legacy')throw new SalesValidationError('استخدم أمر تسجيل الدفعة الآمن.');
      if(method!=='cash'&&method!=='transfer')throw new SalesValidationError('طريقة الدفعة غير صالحة.');
      if (!isNonNegativeInteger(amount) || amount <= 0) {
        throw new SalesValidationError('أدخل مبلغ دفعة صحيحاً أكبر من صفر.');
      }
      const memberRef = doc(db, ...company(companyId), 'members', userId);
      const saleRef = doc(db, ...company(companyId), 'sales', saleId);
      const paymentRef = fixedPaymentId
        ? doc(db, ...company(companyId), 'payments', fixedPaymentId)
        : doc(collection(db, ...company(companyId), 'payments'));
      await runTransaction(db, async (transaction) => {
        const [member, sale, existingPayment] = await Promise.all([
          transaction.get(memberRef), transaction.get(saleRef),
          fixedPaymentId ? transaction.get(paymentRef) : Promise.resolve(null),
        ]);
        if (!canSell(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح تسجيل الدفعات.');
        }
        if(existingPayment?.exists()){const p=existingPayment.data();if(p.saleId===saleId&&p.amount===amount&&p.method===method)return;throw new SalesValidationError('رقم الدفعة مستخدم لعملية مختلفة.');}
        if (!sale.exists() || sale.data().status !== 'posted') {
          throw new SalesValidationError('الفاتورة غير متاحة لتسجيل دفعة.');
        }
        const data = sale.data();
        if (!isNonNegativeInteger(data.remainingAmount) || amount > data.remainingAmount) {
          throw new SalesValidationError('مبلغ الدفعة أكبر من المتبقي على الفاتورة.');
        }
        transaction.set(paymentRef, {
          saleId,
          invoiceNumber: typeof data.invoiceNumber === 'string' ? data.invoiceNumber : '',
          ...(typeof data.customerId === 'string' ? { customerId: data.customerId } : {}),
          customerName: typeof data.customerName === 'string' ? data.customerName : '',
          amount,
          method,
          direction: 'customer',
          createdBy: userId,
          createdAt: serverTimestamp(),
        });
        transaction.update(saleRef, {
          paidAmount: data.paidAmount + amount,
          remainingAmount: data.remainingAmount - amount,
          cashAmount: data.cashAmount + amount,
          creditAmount: data.creditAmount - amount,
          updatedAt: serverTimestamp(),
        });
      });
    },

    async returnSale(companyId: string, userId: string, saleId: string, reason?:string, requestId?:string): Promise<void> {
      void userId;
      if(await this.financeMode(companyId)!=='server-v2') {
        throw new SalesValidationError('إرجاع الفاتورة يحتاج تفعيل نظام الإرجاع والتسوية المالية الآمن للشركة.');
      }
      await executeFinanceCommand({companyId,requestId:requestId??this.newFinanceRequestId(companyId),kind:'return',saleId,reason});
    },

    async recordRefund(companyId:string,userId:string,saleId:string,amount:number,method:Tender,requestId?:string,reason?:string):Promise<void>{
      void userId;
      if(await this.financeMode(companyId)!=='server-v2')throw new SalesValidationError('نظام رد المبالغ الآمن غير مفعّل لهذه الشركة.');
      await executeFinanceCommand({companyId,requestId:requestId??this.newFinanceRequestId(companyId),kind:'refund',saleId,amount,method,reason:reason?.trim()||'تسجيل رد مبلغ تم فعلياً'});
    },

  };
}

export function salesRepository() {
  return createSalesRepository(getFirebaseDb());
}

export function newFinanceRequestId(companyId:string):string { return salesRepository().newFinanceRequestId(companyId); }
