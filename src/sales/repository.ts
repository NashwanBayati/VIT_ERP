import type { Firestore, CollectionReference, DocumentData } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { masterDataRepository } from '../masterData/repository';
import { productRepository } from '../products/repository';
import { resolveItemType } from '../products/productModel';
import { baghdadDateKey, parseBaghdadDate, collectPages, snapshotUnitCost } from '../finance/reporting';
import { boundedDirectSearch, exact, searchableText } from '../components/directSearchModel';
import { normalizePermissions, type Permissions } from '../company/permissions';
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
          customerName: typeof data.customerName === 'string' ? data.customerName : 'بدون عميل',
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
      input: { warehouseId: string; productId: string; quantity: number },
    ): Promise<number> {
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
        if (!isNonNegativeInteger(current)) throw new Error('Invalid stock balance');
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
      options?: { fixedSaleId?: string; createdByName?: string; customerName?: string;
        warehouseName?: string; itemsSnapshot?: InvoiceItem[]; total?: number },
    ): Promise<SavedInvoice> {
      if (!options?.fixedSaleId && browserOffline()) {
        return this.queueSale(companyId, userId, input, options);
      }
      try {
        return await this.postSale(companyId, userId, input, options?.fixedSaleId);
      } catch (error) {
        if (!options?.fixedSaleId && isOfflineError(error)) {
          return this.queueSale(companyId, userId, input, options);
        }
        throw error;
      }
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
      // Fire-and-forget: with offline persistence the write is stored on the
      // device immediately and syncs to Firebase when the network returns.
      void setDoc(ref, {
        status: 'pending',
        tempNumber,
        warehouseId: input.warehouseId,
        warehouseName: options?.warehouseName ?? '',
        ...(input.customerId ? { customerId: input.customerId } : {}),
        customerName: options?.customerName ?? 'زبون نقدي',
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
      }).catch(() => undefined);
      const snapshot = options?.itemsSnapshot ?? [];
      const subtotal = snapshot.reduce((sum, item) => sum + item.total, 0);
      const total = options?.total ?? Math.max(0, subtotal - input.discount);
      return {
        id: ref.id, invoiceNumber: tempNumber, customerId: input.customerId,
        customerName: options?.customerName ?? 'زبون نقدي',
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
        const [member, warehouse, customer, sequence, ...rest] = await Promise.all([
          transaction.get(memberRef),
          transaction.get(warehouseRef),
          customerRef ? transaction.get(customerRef) : Promise.resolve(null),
          transaction.get(sequenceRef),
          ...productRefs.map((ref) => transaction.get(ref)),
          ...stockRefs.map((ref) => transaction.get(ref)),
        ]);
        const products = rest.slice(0, items.length);
        const stocks = rest.slice(items.length);

        if (!canSell(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح إنشاء فواتير البيع.');
        }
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
        // Any amount above the total is not recorded; paid is capped.
        const paidPortion = Math.min(paidAmount, total);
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
          : 'زبون نقدي';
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
    async processPending(companyId: string, userId: string): Promise<void> {
      if (browserOffline()) return;
      const snapshot = await getDocsFromServer(query(
        collection(db, ...company(companyId), 'pendingSales'),
        where('status', '==', 'pending'), orderBy('clientCreatedAt', 'asc'), limit(20),
      ));
      for (const entry of snapshot.docs) {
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
      // Queued offline payments, oldest first.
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
      await updateDoc(doc(db, ...company(companyId), 'pendingSales', pendingId), {
        status: 'cancelled', updatedAt: serverTimestamp(),
      });
    },

    async retryPending(companyId: string, pendingId: string): Promise<void> {
      await updateDoc(doc(db, ...company(companyId), 'pendingSales', pendingId), {
        status: 'pending', updatedAt: serverTimestamp(),
      });
    },

    async setDueDate(
      companyId: string, userId: string, saleId: string, dueDate: Date | null,
    ): Promise<void> {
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
      // Plain setDoc queues in the offline cache and syncs on reconnect.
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
      void setDoc(expenseRef, {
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
      }).catch(() => undefined);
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

    // Generate due occurrences of recurring expenses (rent, AI subscription,
    // owner-defined interval). Occurrence ids are deterministic, so opening
    // the screen twice never duplicates an occurrence.
    async processRecurringExpenses(companyId: string, userId: string, expenses: ExpenseRecord[]): Promise<number> {
      const today = baghdadDateKey(new Date());
      const known = new Set(expenses.map((expense) => expense.id));
      let created = 0;
      for (const template of expenses) {
        if (template.recurrence === 'once' || template.recurringFrom || !template.startDate) continue;
        for (let step = 1; step <= 60; step += 1) {
          const due = nextExpenseDue(template.startDate, template.recurrence, template.intervalDays ?? 0, step);
          if (baghdadDateKey(due) > today) break;
          const occurrenceId = `${template.id}_${baghdadDateKey(due).replace(/-/g, '')}`;
          if (known.has(occurrenceId)) continue;
          try {
            await setDoc(doc(db, ...company(companyId), 'expenses', occurrenceId), {
              title: template.title, amount: template.amount, category: template.category,
              note: template.note, recurrence: 'once', recurringFrom: template.id,
              occurrenceDate: Timestamp.fromDate(due),
              createdBy: userId, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
            });
            created += 1;
          } catch { /* no expenses permission or already exists: skip */ }
        }
      }
      return created;
    },

    async receivePayment(
      companyId: string, userId: string, saleId: string, amount: number,
    ): Promise<'posted' | 'queued'> {
      if (!isNonNegativeInteger(amount) || amount <= 0) {
        throw new SalesValidationError('أدخل مبلغ دفعة صحيحاً أكبر من صفر.');
      }
      if (browserOffline()) {
        void setDoc(doc(collection(db, ...company(companyId), 'pendingPayments')), {
          status: 'pending', saleId, amount, createdBy: userId,
          clientCreatedAt: Date.now(),
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        }).catch(() => undefined);
        return 'queued';
      }
      try {
        await this.postPayment(companyId, userId, saleId, amount);
        return 'posted';
      } catch (error) {
        if (isOfflineError(error)) {
          void setDoc(doc(collection(db, ...company(companyId), 'pendingPayments')), {
            status: 'pending', saleId, amount, createdBy: userId,
            clientCreatedAt: Date.now(),
            createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
          }).catch(() => undefined);
          return 'queued';
        }
        throw error;
      }
    },

    async postPayment(
      companyId: string, userId: string, saleId: string, amount: number,
      fixedPaymentId?: string,
    ): Promise<void> {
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
        if (existingPayment?.exists()) return; // already applied: no duplicate
        if (!canSell(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح تسجيل الدفعات.');
        }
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
          method: 'cash',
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

    async returnSale(companyId: string, userId: string, saleId: string): Promise<void> {
      const memberRef = doc(db, ...company(companyId), 'members', userId);
      const saleRef = doc(db, ...company(companyId), 'sales', saleId);
      await runTransaction(db, async (transaction) => {
        const [member, sale] = await Promise.all([
          transaction.get(memberRef), transaction.get(saleRef),
        ]);
        if (!canSell(...Object.values(memberAccess(member.data())) as [SalesRole, Permissions])) {
          throw new SalesValidationError('صلاحيتك لا تتيح إرجاع الفواتير.');
        }
        if (!sale.exists() || sale.data().status !== 'posted') {
          throw new SalesValidationError('هذه الفاتورة لا يمكن إرجاعها.');
        }
        const data = sale.data();
        const items = Array.isArray(data.items) ? data.items : [];
        const warehouseId = typeof data.warehouseId === 'string' ? data.warehouseId : '';
        if (!warehouseId || items.length === 0) {
          throw new SalesValidationError('بيانات الفاتورة غير مكتملة للإرجاع.');
        }
        const itemWarehouse = (item: unknown) => {
          const w = (item as Record<string, unknown>).warehouseId;
          return typeof w === 'string' && w ? w : warehouseId;
        };
        const stockRefs = items.map((item) => doc(
          db, ...company(companyId), 'warehouseStock',
          stockId(itemWarehouse(item), String((item as Record<string, unknown>).productId ?? '')),
        ));
        const stocks = await Promise.all(stockRefs.map((ref) => transaction.get(ref)));
        items.forEach((entry, index) => {
          const item = entry as Record<string, unknown>;
          const productId = String(item.productId ?? '');
          const quantity = item.quantity;
          if (!productId || !isNonNegativeInteger(quantity)) {
            throw new SalesValidationError('بيانات أصناف الفاتورة غير صحيحة.');
          }
          if (resolveItemType(item) === 'service') return; // services had no stock deduction
          const current = stocks[index].exists() ? stocks[index].data().quantity : 0;
          if (typeof current !== 'number' || !Number.isSafeInteger(current) || !Number.isSafeInteger(current + quantity)) throw new Error('Invalid stock balance');
          transaction.set(stockRefs[index], {
            warehouseId: itemWarehouse(entry), productId, quantity: current + quantity,
            updatedAt: serverTimestamp(),
          });
          transaction.set(doc(collection(db, ...company(companyId), 'inventoryMovements')), {
            productId, warehouseId: itemWarehouse(entry), type: 'return', quantity,
            referenceId: saleId, referenceType: 'sale',
            note: `إرجاع فاتورة ${String(data.invoiceNumber ?? '')}`,
            createdBy: userId, createdAt: serverTimestamp(),
          });
        });
        transaction.update(saleRef, { status: 'returned', updatedAt: serverTimestamp() });
      });
    },

  };
}

export function salesRepository() {
  return createSalesRepository(getFirebaseDb());
}
