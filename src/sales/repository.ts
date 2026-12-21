import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { masterDataRepository } from '../masterData/repository';
import { productRepository } from '../products/repository';
import {
  collection, doc, getDocFromServer, getDocsFromServer, limit, orderBy, query,
  runTransaction, serverTimestamp,
} from './firestoreApi';

export type SalesRole = 'owner' | 'admin' | 'sales' | 'warehouse' | 'accounting' | null;

export type StockBalance = {
  id: string;
  warehouseId: string;
  productId: string;
  quantity: number;
};

export type InvoiceItem = {
  productId: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  total: number;
};

export type RecentSale = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  customerPhone?: string;
  warehouseName: string;
  items: InvoiceItem[];
  subtotal: number;
  discount: number;
  total: number;
  paidAmount: number;
  remainingAmount: number;
  itemCount: number;
  createdAt?: Date;
};

export type SavedInvoice = RecentSale;

export type SaleItemInput = { productId: string; quantity: number };

export type CreateSaleInput = {
  warehouseId: string;
  customerId?: string;
  items: SaleItemInput[];
  discount: number;
  paidAmount: number;
};

export class SalesValidationError extends Error {}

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

export function canSell(role: SalesRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'sales';
}

export function canManageStock(role: SalesRole): boolean {
  return role === 'owner' || role === 'admin' || role === 'warehouse';
}

export function createSalesRepository(db: Firestore) {
  const company = (companyId: string) => ['companies', companyId] as const;

  return {
    async role(companyId: string, userId: string): Promise<SalesRole> {
      const member = await getDocFromServer(doc(db, ...company(companyId), 'members', userId));
      return roleOf(member.data());
    },

    async load(companyId: string, userId?: string) {
      const [role, customersPage, warehousesPage, productsPage, stockSnapshot, salesSnapshot] =
        await Promise.all([
          userId ? this.role(companyId, userId) : Promise.resolve(null),
          masterDataRepository().list(companyId, 'customers'),
          masterDataRepository().list(companyId, 'warehouses'),
          productRepository().list(companyId),
          getDocsFromServer(query(
            collection(db, ...company(companyId), 'warehouseStock'), limit(500),
          )),
          getDocsFromServer(query(
            collection(db, ...company(companyId), 'sales'),
            orderBy('createdAt', 'desc'), limit(50),
          )),
        ]);

      const stock: StockBalance[] = [];
      for (const item of stockSnapshot.docs) {
        const data = item.data();
        if (
          typeof data.warehouseId === 'string' && typeof data.productId === 'string' &&
          isNonNegativeInteger(data.quantity)
        ) {
          stock.push({
            id: item.id,
            warehouseId: data.warehouseId,
            productId: data.productId,
            quantity: data.quantity,
          });
        }
      }

      const sales: RecentSale[] = [];
      for (const item of salesSnapshot.docs) {
        const data = item.data();
        if (
          typeof data.invoiceNumber !== 'string' ||
          !isNonNegativeInteger(data.total) ||
          !isNonNegativeInteger(data.paidAmount) ||
          !isNonNegativeInteger(data.remainingAmount)
        ) continue;
        const createdAt = data.createdAt as { toDate?: () => Date } | undefined;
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
              discount: isNonNegativeInteger(row.discount) ? row.discount : 0,
              total: row.total,
            }];
          })
          : [];
        sales.push({
          id: item.id,
          invoiceNumber: data.invoiceNumber,
          customerName: typeof data.customerName === 'string' ? data.customerName : 'بدون عميل',
          customerPhone: typeof data.customerPhone === 'string' ? data.customerPhone : undefined,
          warehouseName: typeof data.warehouseName === 'string' ? data.warehouseName : '',
          items,
          subtotal: isNonNegativeInteger(data.subtotal) ? data.subtotal : data.total,
          discount: isNonNegativeInteger(data.discount) ? data.discount : 0,
          total: data.total,
          paidAmount: data.paidAmount,
          remainingAmount: data.remainingAmount,
          itemCount: items.length,
          createdAt: typeof createdAt?.toDate === 'function' ? createdAt.toDate() : undefined,
        });
      }

      return {
        role,
        customers: customersPage.records.filter((record) => !record.incomplete && record.values.status === 'active'),
        warehouses: warehousesPage.records.filter((record) => !record.incomplete && record.values.status === 'active'),
        products: productsPage.records.filter((record) => record.input.status === 'active'),
        stock,
        sales,
      };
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
        if (!canManageStock(roleOf(member.data()))) {
          throw new SalesValidationError('صلاحيتك لا تتيح إدخال المخزون.');
        }
        if (!warehouse.exists() || warehouse.data().status !== 'active') {
          throw new SalesValidationError('المخزن المختار غير متاح.');
        }
        if (!product.exists() || product.data().status !== 'active') {
          throw new SalesValidationError('المنتج المختار غير متاح.');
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
    ): Promise<SavedInvoice> {
      if (!input.warehouseId) throw new SalesValidationError('اختر المخزن أولاً.');
      const items = input.items.filter((item) => item.quantity > 0);
      if (items.length === 0) throw new SalesValidationError('أضف منتجاً واحداً على الأقل إلى الفاتورة.');
      if (items.length > 50) throw new SalesValidationError('عدد أصناف الفاتورة كبير جداً.');
      for (const item of items) {
        if (!item.productId || !Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
          throw new SalesValidationError('كميات الفاتورة يجب أن تكون أعداداً صحيحة أكبر من صفر.');
        }
      }
      if (new Set(items.map((item) => item.productId)).size !== items.length) {
        throw new SalesValidationError('المنتج مكرر في الفاتورة.');
      }
      const discount = requireAmount(input.discount, 'الخصم');
      const paidAmount = requireAmount(input.paidAmount, 'المبلغ المدفوع');

      const memberRef = doc(db, ...company(companyId), 'members', userId);
      const warehouseRef = doc(db, ...company(companyId), 'warehouses', input.warehouseId);
      const customerRef = input.customerId
        ? doc(db, ...company(companyId), 'customers', input.customerId)
        : null;
      const sequenceRef = doc(db, ...company(companyId), 'sequences', 'sales');
      const saleRef = doc(collection(db, ...company(companyId), 'sales'));
      const productRefs = items.map((item) => doc(db, ...company(companyId), 'products', item.productId));
      const stockRefs = items.map((item) => doc(
        db, ...company(companyId), 'warehouseStock', stockId(input.warehouseId, item.productId),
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

        if (!canSell(roleOf(member.data()))) {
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
          const available = stock.exists() ? stock.data().quantity : 0;
          if (!isNonNegativeInteger(available)) throw new Error('Invalid stock balance');
          if (available < item.quantity) {
            throw new SalesValidationError(
              `المخزون غير كافٍ لمنتج «${data.name}»: المتاح ${available} والمطلوب ${item.quantity}.`,
            );
          }
          const total = data.salePrice * item.quantity;
          if (!Number.isSafeInteger(total)) throw new SalesValidationError('إجمالي الفاتورة كبير جداً.');
          return {
            productId: item.productId,
            productName: data.name,
            unit: typeof data.unit === 'string' ? data.unit : '',
            quantity: item.quantity,
            unitPrice: data.salePrice,
            discount: 0,
            total,
            available,
          };
        });

        const subtotal = saleItems.reduce((sum, item) => sum + item.total, 0);
        if (!Number.isSafeInteger(subtotal)) throw new SalesValidationError('إجمالي الفاتورة كبير جداً.');
        if (discount > subtotal) throw new SalesValidationError('الخصم أكبر من إجمالي الفاتورة.');
        const total = subtotal - discount;
        if (paidAmount > total) throw new SalesValidationError('المبلغ المدفوع أكبر من إجمالي الفاتورة.');
        const remainingAmount = total - paidAmount;
        if (remainingAmount > 0 && !input.customerId) {
          throw new SalesValidationError('البيع الآجل يحتاج اختيار عميل.');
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
          warehouseId: input.warehouseId,
          warehouseName,
          status: 'posted',
          items: saleItems.map(({ available: _available, ...item }) => item),
          subtotal,
          discount,
          total,
          paidAmount,
          remainingAmount,
          cashAmount: paidAmount,
          creditAmount: remainingAmount,
          createdBy: userId,
          soldAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        saleItems.forEach((item, index) => {
          transaction.set(stockRefs[index], {
            warehouseId: input.warehouseId,
            productId: item.productId,
            quantity: item.available - item.quantity,
            updatedAt: serverTimestamp(),
          });
          transaction.set(movementRefs[index], {
            productId: item.productId,
            warehouseId: input.warehouseId,
            type: 'sale',
            quantity: -item.quantity,
            referenceId: saleRef.id,
            referenceType: 'sale',
            note: `فاتورة ${invoiceNumber}`,
            createdBy: userId,
            createdAt: serverTimestamp(),
          });
        });

        return {
          id: saleRef.id,
          invoiceNumber,
          customerName,
          customerPhone,
          warehouseName,
          items: saleItems.map(({ available: _available, ...item }) => item),
          subtotal,
          discount,
          total,
          paidAmount,
          remainingAmount,
          itemCount: saleItems.length,
          createdAt: new Date(),
        };
      });
    },
  };
}

export function salesRepository() {
  return createSalesRepository(getFirebaseDb());
}
