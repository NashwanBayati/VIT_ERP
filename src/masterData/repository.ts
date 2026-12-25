import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import type { FormValues, MasterKind, MasterValues } from './definitions';
import { definitions, validateMasterForm } from './definitions';
import { normalizePermissions, type PermissionKey } from '../company/permissions';
import {
  collection, deleteField, doc, documentId, getDocFromServer, getDocsFromServer, limit,
  orderBy, query, serverTimestamp, setDoc, startAfter, updateDoc,
} from './firestoreApi';

export type MasterRecord = { id: string; values: FormValues; incomplete: boolean; updatedBy?: string; editorName?: string };
export type MasterPage = { records: MasterRecord[]; nextId: string | null };

export const MASTER_DATA_WRITES_ENABLED = true;
const pageSize = 50;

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
        ? [orderBy(documentId()), startAfter(afterId), limit(pageSize)]
        : [orderBy(documentId()), limit(pageSize)];
      const snapshot = await getDocsFromServer(query(base, ...constraints));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Complete report requires an up-to-date connection');
      }
      const records = snapshot.docs.map((item) => decode(kind, item.id, item.data()));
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
      return { records, nextId: records.length === pageSize ? records[records.length - 1].id : null };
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
