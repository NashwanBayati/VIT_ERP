import type { Firestore } from 'firebase/firestore';
import { boundedDirectSearch, exact, prefix, prefixUpperBound, searchableText } from '../components/directSearchModel';
import { normalizeDigits } from '../contacts/contactModel';
import { getFirebaseDb } from '../firebase';
import { barcodeKey, BarcodeConflictError, BarcodeMigrationError } from '../barcode/barcodeModel';
import { resolveItemType, type ProductInput, validateProduct } from './productModel';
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

export type BarcodeLookup = { kind: 'known'; record: ProductRecord } | { kind: 'unknown'; writable: boolean }
  | { kind: 'conflict' } | { kind: 'inactive'; record: ProductRecord };
export function createProductRepository(db: Firestore) {
  const base = (companyId: string) => ['companies', companyId] as const;
  const index = (companyId: string, key: string) => doc(db, ...base(companyId), 'barcodeIndex', key);
  const marker = (companyId: string) => doc(db, ...base(companyId), 'barcodeSettings', 'indexV1');
  return {
    async findByBarcode(companyId: string, raw: string): Promise<BarcodeLookup> {
      const key = barcodeKey(raw);
      if (!key) throw new Error('أدخل باركود أولاً.');
      const state = await getDocFromServer(marker(companyId));
      if (state.metadata.fromCache || state.metadata.hasPendingWrites) throw new Error('يلزم اتصال مباشر للتحقق من الباركود.');
      const ready = state.exists() && state.data().ready === true;
      if (ready) {
        const claim = await getDocFromServer(index(companyId, key));
        if (claim.metadata.fromCache || claim.metadata.hasPendingWrites) throw new Error('يلزم اتصال مباشر للتحقق من الباركود.');
        if (!claim.exists()) return { kind: 'unknown', writable: true };
        const data = claim.data();
        if (data.status !== 'claimed' || typeof data.productId !== 'string') return { kind: 'conflict' };
        const product = await getDocFromServer(doc(db, ...base(companyId), 'products', data.productId));
        if (product.metadata.fromCache || product.metadata.hasPendingWrites) throw new Error('يلزم اتصال مباشر للتحقق من الباركود.');
        if (!product.exists() || barcodeKey(text(product.data().barcode)) !== key || product.data().barcodeKey !== key) return { kind: 'conflict' };
        const record = decodeProduct(product.id, product.data());
        return record.input.status === 'active' ? { kind: 'known', record } : { kind: 'inactive', record };
      }
      // Legacy companies: exhaust every page, detect ambiguity and never claim
      // unknown codes before trusted migration. No first-page false negatives.
      let after: string | undefined;
      let found: ProductRecord | undefined;
      do {
        const page = await this.list(companyId, after, { requireLive: true, includeEditorNames: false });
        for (const record of page.records) {
          let matches = false;
          try { matches = barcodeKey(record.input.barcode) === key; } catch { /* malformed legacy code */ }
          if (matches) {
            if (found) return { kind: 'conflict' };
            found = record;
          }
        }
        after = page.nextId ?? undefined;
      } while (after);
      return found ? { kind: found.input.status === 'active' ? 'known' : 'inactive', record: found } : { kind: 'unknown', writable: false };
    },
    async stockForProduct(companyId: string, productId: string) {
      const result = await getDocsFromServer(query(
        collection(db, ...base(companyId), 'warehouseStock'), where('productId', '==', productId),
      ));
      if (result.metadata.fromCache || result.metadata.hasPendingWrites) throw new Error('يلزم اتصال مباشر للتحقق من المخزون.');
      return result.docs.map(item => {
        const data = item.data();
        if (typeof data.warehouseId !== 'string' || data.productId !== productId || !Number.isSafeInteger(data.quantity))
          throw new Error('رصيد المنتج يحتاج مراجعة.');
        return { id: item.id, warehouseId: data.warehouseId as string, productId, quantity: data.quantity as number };
      });
    },
    async stockAndWarehouses(companyId: string) {
      const [stockSnapshot, warehouseSnapshot] = await Promise.all([
        getDocsFromServer(query(
          collection(db, 'companies', companyId, 'warehouseStock'), limit(501),
        )),
        getDocsFromServer(query(
          collection(db, 'companies', companyId, 'warehouses'), limit(51),
        )),
      ]);
      const warehouses = warehouseSnapshot.docs
        .filter((item) => item.data().status === 'active')
        .map((item) => ({
          id: item.id,
          name: typeof item.data().name === 'string' ? item.data().name : '',
        }));
      const stock = stockSnapshot.docs.flatMap((item) => {
        const data = item.data();
        return typeof data.warehouseId === 'string' && typeof data.productId === 'string'
          && typeof data.quantity === 'number' && Number.isSafeInteger(data.quantity)
          ? [{ warehouseId: data.warehouseId, productId: data.productId, quantity: data.quantity }]
          : [];
      });
      return { warehouses, stock, complete: stockSnapshot.docs.length <= 500 && warehouseSnapshot.docs.length <= 50
        && stock.length === stockSnapshot.docs.length };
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
        ? [orderBy(documentId()), startAfter(afterId), limit(51)]
        : [orderBy(documentId()), limit(51)];
      const snapshot = await getDocsFromServer(query(base, ...constraints));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Complete report requires an up-to-date connection');
      }
      const editorIds = new Set<string>();
      const records = snapshot.docs.slice(0, 50).map(item => {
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
      return { records: result, nextId: snapshot.docs.length > 50 ? result[result.length - 1].id : null };
    },
    async searchDirect(companyId: string, input: string) {
      const term = searchableText(input);
      const base = collection(db, 'companies', companyId, 'products');
      return boundedDirectSearch([exact('sku', [term, normalizeDigits(term)]), exact('barcode', [term, normalizeDigits(term)]), prefix('name', term)],
        async (filter, max) => {
          const upper = prefixUpperBound(filter.values[0]);
          const constraints = filter.match === 'prefix'
            ? [where(filter.field, '>=', filter.values[0]), ...(upper ? [where(filter.field, '<', upper)] : []), orderBy(filter.field)]
            : [where(filter.field, 'in', filter.values)];
          const snapshot = await getDocsFromServer(query(base, ...constraints, limit(max)));
          if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) throw new Error('Direct search requires a current connection');
          return snapshot.docs.map(item => {
            const { updatedBy, ...record } = decodeProduct(item.id, item.data());
            return { ...record, editorName: updatedBy ? 'غير متاح' : undefined };
          });
        }, row => row.id);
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
    async create(companyId: string, input: ProductInput, userId: string): Promise<string> {
      const values = validateProduct(input);
      const key = barcodeKey(values.barcode);
      if (!userId) throw new Error('Missing product editor');
      const product = doc(collection(db, 'companies', companyId, 'products'));
      const counter = doc(db, 'companies', companyId, 'sequences', 'products');
      await runTransaction(db, async (transaction) => {
        const current = await transaction.get(counter);
        if (key) {
          const state = await transaction.get(marker(companyId));
          const claim = await transaction.get(index(companyId, key));
          if (!state.exists() || state.data().ready !== true) throw new BarcodeMigrationError('تهيئة الباركود لهذه الشركة لم تكتمل. راجع الإدارة.');
          if (claim.exists()) throw new BarcodeConflictError('الباركود مسجل لمنتج آخر أو يحتاج مراجعة.');
          transaction.set(index(companyId, key), { productId: product.id, status: 'claimed' });
        }
        const previous = current.exists() ? current.data().lastNumber : 99;
        if (!Number.isSafeInteger(previous) || previous < 99 || previous >= Number.MAX_SAFE_INTEGER) {
          throw new Error('Invalid product numbering sequence');
        }
        const next = previous + 1;
        transaction.set(counter, { lastNumber: next, productId: product.id });
        transaction.set(product, {
          ...values, ...(key ? { barcodeKey: key } : {}), sku: String(next), createdBy: userId, updatedBy: userId,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
      });
      return product.id;
    },
    async update(companyId: string, id: string, input: ProductInput, userId: string): Promise<void> {
      const values = validateProduct(input);
      const key = barcodeKey(values.barcode);
      if (!userId) throw new Error('Missing product editor');
      const product = doc(db, 'companies', companyId, 'products', id);
      await runTransaction(db, async (transaction) => {
        const existing = await transaction.get(product);
        if (!existing.exists()) throw new Error('Product no longer exists');
        const prior = existing.data();
        const oldKey = text(prior.barcodeKey);
        const changed = text(prior.barcode) !== values.barcode;
        if (changed) {
          const state = key ? await transaction.get(marker(companyId)) : null;
          const previousClaim = oldKey ? await transaction.get(index(companyId, oldKey)) : null;
          const nextClaim = key && key !== oldKey ? await transaction.get(index(companyId, key)) : previousClaim;
          if (key && (!state?.exists() || state.data()?.ready !== true)) throw new BarcodeMigrationError('تهيئة الباركود لهذه الشركة لم تكتمل. راجع الإدارة.');
          if (oldKey && (!previousClaim?.exists() || previousClaim.data()?.productId !== id || previousClaim.data()?.status !== 'claimed')) throw new BarcodeConflictError('ربط الباركود القديم يحتاج مراجعة.');
          if (key && key !== oldKey && nextClaim?.exists()) throw new BarcodeConflictError('الباركود مسجل لمنتج آخر أو يحتاج مراجعة.');
          if (oldKey && oldKey !== key) transaction.delete(index(companyId, oldKey));
          if (key && key !== oldKey) transaction.set(index(companyId, key), { productId: id, status: 'claimed' });
        }
        transaction.update(product, {
          ...values,
          ...(changed ? { barcodeKey: key || deleteField() } : {}),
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
