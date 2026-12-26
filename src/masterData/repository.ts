import type { Firestore } from 'firebase/firestore';
import { boundedDirectSearch, exact, prefix, prefixUpperBound, searchableText, phoneSearchTerms } from '../components/directSearchModel';
import { getFirebaseDb } from '../firebase';
import type { FormValues, MasterKind, MasterValues } from './definitions';
import { definitions, validateMasterForm } from './definitions';
import { contactRecordMatches, cleanPhone, isPhoneOnlyName, phoneComparisonKey, normalizeDigits, type ContactQuery } from '../contacts/contactModel';
import { normalizePermissions, type PermissionKey } from '../company/permissions';
import {
  collection, deleteField, doc, documentId, getDocFromServer, getDocsFromServer, limit,
  orderBy, query, runTransaction, serverTimestamp, setDoc, startAfter, updateDoc, where,
} from './firestoreApi';

export type MasterRecord = { id: string; values: FormValues; incomplete: boolean; updatedBy?: string; editorName?: string };
export type MasterPage = { records: MasterRecord[]; nextId: string | null };

export const MASTER_DATA_WRITES_ENABLED = true;
const pageSize = 50;
export const DEFAULT_WAREHOUSE_ID = 'vit-default-warehouse';

function decode(kind: MasterKind, id: string, data: Record<string, unknown>): MasterRecord {
  let incomplete = data.status !== 'active' && data.status !== 'inactive';
  const values: FormValues = { status: data.status === 'inactive' ? 'inactive' : 'active' };
  for (const field of definitions[kind].fields) {
    const value = data[field.name];
    if (typeof value === 'string' && !field.numeric) {
      values[field.name] = value;
    } else if (typeof value === 'number' && field.numeric && Number.isSafeInteger(value) && value >= 0) {
      values[field.name] = String(value);
    } else {
      values[field.name] = '';
      if (field.required || (value !== undefined && value !== null)) incomplete = true;
    }
  }
  if (!values.name?.trim()) incomplete = true;
  const updatedBy = kind === 'customers' && typeof data.updatedBy === 'string'
    && data.updatedBy.length > 0 && !data.updatedBy.includes('/') ? data.updatedBy : undefined;
  return { id, values, incomplete, updatedBy };
}

export function createMasterDataRepository(db: Firestore, writeEnabled: boolean) {
  return {
    async canEdit(companyId: string, userId: string, kind: MasterKind = 'products'): Promise<boolean> {
      const member = await getDocFromServer(doc(db, 'companies', companyId, 'members', userId));
      const data = member.data();
      if (!member.exists() || data?.status !== 'active') return false;
      if (data.role === 'owner' || data.role === 'admin') return true;
      const permission: PermissionKey = kind === 'warehouses' ? 'inventory' : kind;
      return normalizePermissions(String(data.role ?? ''), data.permissions)[permission];
    },
    async list(companyId: string, kind: MasterKind, afterId?: string, options?: { requireLive?: boolean; includeEditorNames?: boolean }): Promise<MasterPage> {
      const base = collection(db, 'companies', companyId, kind);
      const constraints = afterId
        ? [orderBy(documentId()), startAfter(afterId), limit(pageSize + 1)]
        : [orderBy(documentId()), limit(pageSize + 1)];
      const snapshot = await getDocsFromServer(query(base, ...constraints));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Complete report requires an up-to-date connection');
      }
      const records = snapshot.docs.slice(0, pageSize).map((item) => decode(kind, item.id, item.data()));
      if (kind === 'customers' && options?.includeEditorNames !== false) {
        const editorIds = [...new Set(records.map((record) => record.updatedBy).filter((id): id is string => !!id))];
        const editors = await Promise.all(editorIds.map(async (id) => {
          try {
            const member = await getDocFromServer(doc(db, 'companies', companyId, 'members', id));
            const name = member.data()?.displayName;
            return [id, typeof name === 'string' && name.trim() ? name.trim() : 'غير متاح'] as const;
          } catch {
            return [id, 'غير متاح'] as const;
          }
        }));
        const names = new Map(editors);
        for (const record of records) {
          if (record.updatedBy) record.editorName = names.get(record.updatedBy) ?? 'غير متاح';
        }
      }
      return { records, nextId: snapshot.docs.length > pageSize ? records[records.length - 1].id : null };
    },
    async searchDirect(companyId: string, kind: MasterKind, input: string) {
      const term = searchableText(input);
      const base = collection(db, 'companies', companyId, kind);
      const filters = kind === 'warehouses' ? [exact('code', [term, normalizeDigits(term)]), prefix('name', term)]
        : kind === 'customers' || kind === 'suppliers'
          ? [...(isPhoneOnlyName(term) ? [exact('phoneNumber', phoneSearchTerms(term, cleanPhone(term), phoneComparisonKey(term)))] : []), prefix('name', term)]
          : [exact('sku', [term, normalizeDigits(term)]), exact('barcode', [term, normalizeDigits(term)]), prefix('name', term)];
      return boundedDirectSearch(filters, async (filter, max) => {
        const upper = prefixUpperBound(filter.values[0]);
        const constraints = filter.match === 'prefix'
          ? [where(filter.field, '>=', filter.values[0]), ...(upper ? [where(filter.field, '<', upper)] : []), orderBy(filter.field)]
          : [where(filter.field, 'in', filter.values)];
        const snapshot = await getDocsFromServer(query(base, ...constraints, limit(max)));
          if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) throw new Error('Direct search requires a current connection');
        return snapshot.docs.map(item => { const record = decode(kind, item.id, item.data());
          return { ...record, editorName: record.updatedBy ? 'غير متاح' : undefined }; });
      }, row => row.id);
    },
    async findContactRecords(companyId: string, kind: 'customers' | 'suppliers', query: ContactQuery): Promise<MasterRecord[]> {
      if (!query.name?.trim() && !query.phone?.trim()) return [];
      const matches: MasterRecord[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      // The collection is already scoped by company access/rules. No contact
      // name/phone is transmitted as a new document or external search.
      do {
        const page = await this.list(companyId, kind, cursor, { requireLive: true, includeEditorNames: false });
        matches.push(...page.records.filter(record => contactRecordMatches(record, query)));
        if (!page.nextId) return matches;
        if (seen.has(page.nextId)) throw new Error('Repeating contact search cursor');
        seen.add(page.nextId);
        cursor = page.nextId;
      } while (cursor);
      return matches;
    },
    // Read the exact saved company record, independent of list pagination.
    async getById(companyId: string, kind: MasterKind, id: string): Promise<MasterRecord> {
      const snapshot = await getDocFromServer(doc(db, 'companies', companyId, kind, id));
      if (!snapshot.exists()) throw new Error('Saved record unavailable');
      const record = decode(kind, snapshot.id, snapshot.data());
      if (record.updatedBy) {
        try {
          const member = await getDocFromServer(doc(db, 'companies', companyId, 'members', record.updatedBy));
          const name = member.data()?.displayName;
          record.editorName = typeof name === 'string' && name.trim() ? name.trim() : 'غير متاح';
        } catch { record.editorName = 'غير متاح'; }
      }
      return record;
    },
    // During first-run setup, an empty company needs a usable warehouse
    // before stock can be received. Never overwrite or re-enable an existing
    // warehouse; a deterministic ID and transaction make retries idempotent.
    async ensureDefaultWarehouse(companyId: string): Promise<string | null> {
      const base = collection(db, 'companies', companyId, 'warehouses');
      const existing = await getDocsFromServer(query(base, limit(1)));
      if (!existing.empty) {
        const active = await getDocsFromServer(query(base, where('status', '==', 'active'), limit(1)));
        return active.docs[0]?.id ?? null;
      }
      if (!writeEnabled) throw new Error('Master data writes have not been enabled');
      const ref = doc(base, DEFAULT_WAREHOUSE_ID);
      return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(ref);
        if (snapshot.exists()) {
          return snapshot.data().status === 'active' ? snapshot.id : null;
        }
        const values = validateMasterForm('warehouses', {
          name: 'المخزن الرئيسي', code: 'MAIN', status: 'active',
        });
        transaction.set(ref, { ...values, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        return ref.id;
      });
    },
    async save(companyId: string, kind: MasterKind, form: FormValues, id?: string, userId?: string): Promise<string> {
      if (!writeEnabled) throw new Error('Master data writes have not been enabled');
      const values: MasterValues = validateMasterForm(kind, form);
      const base = collection(db, 'companies', companyId, kind);
      if (kind === 'customers') {
        if (!userId) throw new Error('Missing customer editor');
        if (id) {
          await updateDoc(doc(base, id), {
            ...values,
            creditLimit: values.creditLimit ?? deleteField(),
            updatedBy: userId,
            updatedAt: serverTimestamp(),
          });
          return id;
        }
        const customerRef = doc(base);
        await setDoc(customerRef, {
          ...values, createdBy: userId, updatedBy: userId,
          createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
        });
        return customerRef.id;
      }
      if (id) {
        await updateDoc(doc(base, id), { ...values, updatedAt: serverTimestamp() });
        return id;
      }
      const recordRef = doc(base);
      await setDoc(recordRef, { ...values, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      return recordRef.id;
    },
  };
}

export function masterDataRepository() {
  return createMasterDataRepository(getFirebaseDb(), MASTER_DATA_WRITES_ENABLED);
}
