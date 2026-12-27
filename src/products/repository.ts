import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { normalizePermissions } from '../company/permissions';
import { resolveItemType, type ProductInput, validateProduct, validateOpeningStock, type OpeningStockDraft, ProductValidationError } from './productModel';
import {
  collection, deleteField, doc, documentId, getDocFromServer, getDocsFromServer, limit,
  orderBy, query, runTransaction, serverTimestamp, setDoc, startAfter, where,
} from './firestoreApi';

export type CategoryRecord = { id: string; name: string };
export type ProductRecord = {
  id: string;
  sku: string;
  input: ProductInput;
  editorName?: string;
  imageId?: string;
};

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function amount(value: unknown): string {
  if (value === undefined) return '';
  if (!Number.isSafeInteger(value) || typeof value !== 'number' || value < 0) throw new Error('Invalid product amount');
  return String(value);
}

function decodeProduct(id: string, data: Record<string, unknown>): ProductRecord & { updatedBy: string } {
  if (
    typeof data.name !== 'string' || !data.name.trim() || typeof data.unit !== 'string' ||
    !data.unit.trim() || typeof data.sku !== 'string' || !/^[1-9]\d*$/.test(data.sku) ||
    (data.status !== 'active' && data.status !== 'inactive') ||
    (data.imageId !== undefined && (typeof data.imageId !== 'string' || !/^[A-Za-z0-9]{20}$/.test(data.imageId)))
  ) throw new Error('Invalid product record');
  return {
    id, sku: data.sku, imageId: data.imageId as string | undefined,
    input: {
      name: data.name, unit: data.unit, barcode: text(data.barcode),
      description: text(data.description), notes: text(data.notes),
      categoryId: text(data.categoryId), status: data.status,
      purchasePrice: amount(data.purchasePrice), salePrice: amount(data.salePrice),
      minimumStock: amount(data.minimumStock), itemType: resolveItemType(data),
    },
    updatedBy: text(data.updatedBy),
  };
}

export function createProductRepository(db: Firestore) {
  return {
    async stockAndWarehouses(companyId: string, includeProductId?: string) {
      // The chooser must include every active warehouse, not just the first 50.
      const warehouseBase = collection(db, 'companies', companyId, 'warehouses');
      const readWarehouses = async () => {
        const warehouses: { id: string; name: string }[] = [];
        let after: string | undefined;
        while (true) {
          const page = await getDocsFromServer(query(warehouseBase, orderBy(documentId()),
            ...(after ? [startAfter(after)] : []), limit(50)));
          for (const item of page.docs) {
            if (item.data().status === 'active' && typeof item.data().name === 'string') {
              warehouses.push({ id: item.id, name: item.data().name });
            }
          }
          if (page.size < 50) return warehouses;
          after = page.docs[page.docs.length - 1].id;
        }
      };
      const stockBase = collection(db, 'companies', companyId, 'warehouseStock');
      const [stockSnapshot, warehouses, newProductSnapshot] = await Promise.all([
        getDocsFromServer(query(stockBase, limit(500))),
        readWarehouses(),
        includeProductId ? getDocsFromServer(query(stockBase, where('productId', '==', includeProductId))) : Promise.resolve(null),
      ]);
      const mergedStock = new Map(stockSnapshot.docs.map(item => [item.id, item]));
      for (const item of newProductSnapshot?.docs ?? []) mergedStock.set(item.id, item);
      const stock = [...mergedStock.values()].flatMap((item) => {
        const data = item.data();
        return typeof data.warehouseId === 'string' && typeof data.productId === 'string'
          && typeof data.quantity === 'number' && Number.isSafeInteger(data.quantity)
          ? [{ warehouseId: data.warehouseId, productId: data.productId, quantity: data.quantity }]
          : [];
      });
      return { warehouses, stock };
    },
    async categories(companyId: string): Promise<CategoryRecord[]> {
      const result = await getDocsFromServer(query(
        collection(db, 'companies', companyId, 'categories'), orderBy(documentId()), limit(500),
      ));
      if (result.size === 500) throw new Error('Too many categories to display safely');
      return result.docs.map((item) => {
        const data = item.data();
        if (typeof data.name !== 'string' || !data.name.trim() || data.status !== 'active') throw new Error('Invalid category');
        return { id: item.id, name: data.name };
      });
    },
    async addCategory(companyId: string, categoryName: string): Promise<void> {
      const name = categoryName.trim();
      if (!name || name.length > 120) throw new Error('اسم التصنيف مطلوب ويجب ألا يتجاوز 120 حرفاً.');
      await setDoc(doc(collection(db, 'companies', companyId, 'categories')), {
        name, status: 'active', createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
    },
    async list(companyId: string, afterId?: string, options?: { requireLive?: boolean; includeEditorNames?: boolean }): Promise<{ records: ProductRecord[]; nextId: string | null }> {
      const base = collection(db, 'companies', companyId, 'products');
      const constraints = afterId
        ? [orderBy(documentId()), startAfter(afterId), limit(50)]
        : [orderBy(documentId()), limit(50)];
      const snapshot = await getDocsFromServer(query(base, ...constraints));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Complete report requires an up-to-date connection');
      }
      const editorIds = new Set<string>();
      const records = snapshot.docs.map(item => {
        const record = decodeProduct(item.id, item.data());
        if (options?.includeEditorNames !== false && record.updatedBy && !record.updatedBy.includes('/')) editorIds.add(record.updatedBy);
        return record;
      });
      const names = new Map(await Promise.all([...editorIds].map(async (id) => {
        try {
          const member = await getDocFromServer(doc(db, 'companies', companyId, 'members', id));
          const name = member.data()?.displayName;
          return [id, typeof name === 'string' && name.trim() ? name.trim() : 'غير متاح'] as const;
        } catch { return [id, 'غير متاح'] as const; }
      })));
      const result: ProductRecord[] = records.map(({ updatedBy, ...record }) => ({
        ...record, editorName: updatedBy ? names.get(updatedBy) ?? 'غير متاح' : undefined,
      }));
      return { records: result, nextId: result.length === 50 ? result[result.length - 1].id : null };
    },
    // The newly saved product may not be in the first document-ID page.
    async getById(companyId: string, id: string): Promise<ProductRecord> {
      const snapshot = await getDocFromServer(doc(db, 'companies', companyId, 'products', id));
      if (!snapshot.exists()) throw new Error('Saved product unavailable');
      const { updatedBy, ...record } = decodeProduct(snapshot.id, snapshot.data());
      if (updatedBy && !updatedBy.includes('/')) {
        try {
          const member = await getDocFromServer(doc(db, 'companies', companyId, 'members', updatedBy));
          const name = member.data()?.displayName;
          record.editorName = typeof name === 'string' && name.trim() ? name.trim() : 'غير متاح';
        } catch { record.editorName = 'غير متاح'; }
      }
      return record;
    },
    newProductId(companyId: string): string {
      return doc(collection(db, 'companies', companyId, 'products')).id;
    },
    async create(companyId: string, input: ProductInput, userId: string,
      options?: { productId?: string; openingStock?: OpeningStockDraft }): Promise<string> {
      const values = validateProduct(input);
      const opening = validateOpeningStock(input, options?.openingStock);
      if (!userId) throw new Error('Missing product editor');
      if (options?.productId && !/^[A-Za-z0-9]{20}$/.test(options.productId)) throw new Error('Invalid product ID');
      const product = options?.productId
        ? doc(db, 'companies', companyId, 'products', options.productId)
        : doc(collection(db, 'companies', companyId, 'products'));
      const counter = doc(db, 'companies', companyId, 'sequences', 'products');
      // Keep the opening movement ID tied to this new product. An ambiguous
      // save retry reuses the same product ID, and must never add stock twice.
      const movement = doc(db, 'companies', companyId, 'inventoryMovements', `opening_${product.id}`);
      const memberRef = doc(db, 'companies', companyId, 'members', userId);
      const warehouseRef = opening ? doc(db, 'companies', companyId, 'warehouses', opening.warehouseId) : undefined;
      const assertMember = (member: { exists(): boolean; data(): Record<string, unknown> | undefined }) => {
        const data = member.data();
        if (!member.exists() || data?.status !== 'active'
          || !normalizePermissions(String(data.role ?? ''), data.permissions).inventory) {
          throw new ProductValidationError('صلاحيتك لا تتيح إدخال المخزون.');
        }
      };
      // Validate before creating the product; repeat inside the stock transaction.
      if (opening && warehouseRef) {
        const [member, warehouse] = await Promise.all([getDocFromServer(memberRef), getDocFromServer(warehouseRef)]);
        assertMember(member);
        if (!warehouse.exists() || warehouse.data().status !== 'active') throw new ProductValidationError('المخزن المختار غير متاح.');
      }
      const isSameProduct = (data: Record<string, unknown> | undefined) => !!data && data.createdBy === userId
        && Object.entries(values).every(([key, value]) => data[key] === value)
        && ['purchasePrice', 'salePrice', 'minimumStock'].every(key => data[key] === (values as Record<string, unknown>)[key]);
      try {
        await runTransaction(db, async (transaction) => {
        const existing = options?.productId ? await transaction.get(product) : undefined;
        if (existing?.exists()) {
          if (!isSameProduct(existing.data())) throw new ProductValidationError('هذا المنتج حُفظ سابقاً. راجع السجل في القائمة وأدخل أي تعديل في شاشة تعديل المنتج أو المخزون.');
          return;
        }
        const current = await transaction.get(counter);
        const previous = current.exists() ? current.data().lastNumber : 99;
        if (!Number.isSafeInteger(previous) || previous < 99 || previous >= Number.MAX_SAFE_INTEGER) {
          throw new Error('Invalid product numbering sequence');
        }
        const next = previous + 1;
        transaction.set(counter, { lastNumber: next, productId: product.id });
        transaction.set(product, {
          ...values, sku: String(next), createdBy: userId, updatedBy: userId,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        });
      } catch (error) {
        // A commit acknowledgement can be lost, and emulator/rules conflicts
        // sometimes surface permission-denied instead of an automatic retry.
        // Confirm only this exact draft ID and payload from the server.
        const existing = options?.productId ? await getDocFromServer(product).catch(() => null) : null;
        if (!existing?.exists() || !isSameProduct(existing.data())) throw error;
      }
      // Existing deployed rules impose a document-access limit on combined
      // numbering/product/stock/movement writes. Use the existing stock
      // adjustment shape in a second transaction, with a durable idempotency
      // key. A failed second step is explicit and retries reuse the product ID.
      if (opening && warehouseRef) {
        const matchesMovement = (data: Record<string, unknown> | undefined) => !!data
          && data.warehouseId === opening.warehouseId && data.productId === product.id && data.quantity === opening.quantity
          && data.createdBy === userId && data.type === 'adjustment';
        try {
          const stockRef = doc(db, 'companies', companyId, 'warehouseStock', `${opening.warehouseId}_${product.id}`);
          await runTransaction(db, async transaction => {
            const previousMovement = await transaction.get(movement);
            if (previousMovement.exists()) {
              const prior = previousMovement.data();
              if (!matchesMovement(prior)) {
                throw new ProductValidationError('الرصيد الأولي محفوظ مسبقاً. استخدم شاشة المخزون لتعديل الكمية.');
              }
              return;
            }
            const [member, warehouse, savedProduct, stock] = await Promise.all([
              transaction.get(memberRef), transaction.get(warehouseRef),
              transaction.get(product), transaction.get(stockRef),
            ]);
            assertMember(member);
            if (!warehouse.exists() || warehouse.data().status !== 'active') throw new ProductValidationError('المخزن المختار غير متاح.');
            if (!savedProduct.exists() || savedProduct.data().status !== 'active'
              || resolveItemType(savedProduct.data()) === 'service') throw new ProductValidationError('المنتج غير متاح للمخزون.');
            const current = stock.exists() ? stock.data().quantity : 0;
            if (!Number.isSafeInteger(current) || current < 0 || !Number.isSafeInteger(current + opening.quantity)) throw new ProductValidationError('الكمية غير صالحة.');
            transaction.set(stockRef, {
              warehouseId: opening.warehouseId, productId: product.id,
              quantity: current + opening.quantity, updatedAt: serverTimestamp(),
            });
            transaction.set(movement, {
              productId: product.id, warehouseId: opening.warehouseId,
              type: 'adjustment', quantity: opening.quantity, referenceType: 'adjustment',
              note: 'رصيد أولي عند إنشاء المنتج', createdBy: userId, createdAt: serverTimestamp(),
            });
          });
        } catch (error) {
          const verified = await getDocFromServer(movement).catch(() => null);
          if (verified?.exists() && matchesMovement(verified.data())) return product.id;
          const detail = error instanceof ProductValidationError ? error.message : 'تحقق من الاتصال والصلاحية.';
          throw new ProductValidationError(`حُفظ المنتج، ولم يتأكد حفظ الرصيد الأولي. ${detail} أعد الحفظ من نفس النموذج دون إنشاء سجل جديد.`);
        }
      }
      return product.id;
    },
    async update(companyId: string, id: string, input: ProductInput, userId: string): Promise<void> {
      const values = validateProduct(input);
      if (!userId) throw new Error('Missing product editor');
      const product = doc(db, 'companies', companyId, 'products', id);
      await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(product);
        if (!existing.exists()) throw new Error('Product no longer exists');
        transaction.update(product, {
          ...values,
          purchasePrice: values.purchasePrice ?? deleteField(),
          salePrice: values.salePrice ?? deleteField(),
          minimumStock: values.minimumStock ?? deleteField(),
          updatedBy: userId, updatedAt: serverTimestamp(),
        });
      });
    },
    newImageId(companyId: string, productId: string): string {
      return doc(collection(db, 'companies', companyId, 'products', productId, 'imageIds')).id;
    },
    async imageId(companyId: string, productId: string): Promise<string | undefined> {
      const product = await getDocFromServer(doc(db, 'companies', companyId, 'products', productId));
      if (!product.exists()) throw new Error('Product no longer exists');
      const imageId = product.data().imageId;
      if (imageId !== undefined && (typeof imageId !== 'string' || !/^[A-Za-z0-9]{20}$/.test(imageId))) {
        throw new Error('Invalid image reference');
      }
      return imageId;
    },
    async setImage(companyId: string, productId: string, oldImageId: string | undefined, imageId: string | undefined, userId: string): Promise<void> {
      await runTransaction(db, async (transaction) => {
        const product = doc(db, 'companies', companyId, 'products', productId);
        const existing = await transaction.get(product);
        if (!existing.exists()) throw new Error('Product no longer exists');
        if (existing.data().imageId !== oldImageId) throw new Error('Product image changed concurrently');
        transaction.update(product, { imageId: imageId ?? deleteField(), updatedBy: userId, updatedAt: serverTimestamp() });
      });
    },
  };
}

export function productRepository() {
  return createProductRepository(getFirebaseDb());
}
