import type { Firestore } from 'firebase/firestore';
import { boundedDirectSearch, exact, prefix, prefixUpperBound, searchableText } from '../components/directSearchModel';
import { normalizeDigits } from '../contacts/contactModel';
import { getFirebaseDb } from '../firebase';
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

export function createProductRepository(db: Firestore) {
  return {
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
      if (!userId) throw new Error('Missing product editor');
      const product = doc(collection(db, 'companies', companyId, 'products'));
      const counter = doc(db, 'companies', companyId, 'sequences', 'products');
      await runTransaction(db, async (transaction) => {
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
