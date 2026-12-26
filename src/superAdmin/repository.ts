import { boundedDirectSearch, exact, prefix, prefixUpperBound, searchableText } from '../components/directSearchModel';
import { cursorPage, type Page } from '../components/listPagination';
import { getFirebaseDb } from '../firebase';
import {
  collection, doc, documentId, orderBy, startAfter, getDocFromServer, getDocsFromServer, limit, query, where,
  serverTimestamp, setDoc, Timestamp, updateDoc,
} from '../company/firestoreApi';

export type CompanyLicense = {
  id: string;
  name: string;
  ownerId: string;
  createdAt?: Date;
  trialEndsAt?: Date;
  licenseStatus: string;
  licenseEndsAt?: Date;
  workerLimit: number;
  workerCount?: number;
};

export type Pricing = {
  managerMonthly: number;
  oneWorkerMonthly: number;
  twoWorkersMonthly: number;
  fiveWorkersMonthly: number;
  sixWorkersMonthly: number | null;
};

export const DEFAULT_PRICING: Pricing = {
  managerMonthly: 5000,
  oneWorkerMonthly: 3000,
  twoWorkersMonthly: 5000,
  fiveWorkersMonthly: 10000,
  sixWorkersMonthly: null, // not decided yet — do not invent a price
};

function dateOf(value: unknown): Date | undefined {
  const candidate = value as { toDate?: () => Date } | undefined;
  return typeof candidate?.toDate === 'function' ? candidate.toDate() : undefined;
}

export function superAdminRepository() {
  const db = getFirebaseDb();
  return {
    async isSuperAdmin(userId: string): Promise<boolean> {
      try {
        const snapshot = await getDocFromServer(doc(db, 'systemConfig', 'superAdmins'));
        const uids = snapshot.data()?.uids;
        return Array.isArray(uids) && uids.includes(userId);
      } catch {
        return false;
      }
    },
    async searchCompanies(input: string) {
      const term = searchableText(input);
      const base = collection(db, 'companies');
      return boundedDirectSearch<CompanyLicense>([
        exact('id', /^[A-Za-z0-9_-]+$/.test(term) ? [term] : []), prefix('name', term),
      ], async (filter, max) => {
        const upper = prefixUpperBound(filter.values[0]);
        const constraints = filter.match === 'prefix'
          ? [where('name', '>=', filter.values[0]), ...(upper ? [where('name', '<', upper)] : []), orderBy('name')]
          : [where(documentId(), 'in', filter.values)];
        const snapshot = await getDocsFromServer(query(base, ...constraints, limit(max)));
          if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) throw new Error('Direct search requires a current connection');
        return snapshot.docs.map(entry => {
          const data = entry.data();
          return { id: entry.id, name: String(data.name ?? 'بدون اسم'), ownerId: String(data.ownerId ?? ''),
            createdAt: dateOf(data.createdAt), trialEndsAt: dateOf(data.trialEndsAt), licenseStatus: String(data.licenseStatus ?? 'trial'),
            licenseEndsAt: dateOf(data.licenseEndsAt), workerLimit: typeof data.workerLimit === 'number' ? data.workerLimit : 0 };
        });
      }, row => row.id);
    },
    async companies(after?: string): Promise<Page<CompanyLicense>> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies'), orderBy(documentId()), ...(after ? [startAfter(after)] : []), limit(26),
      ));
      const rows: CompanyLicense[] = [];
      const page = cursorPage(snapshot.docs, 25, entry => entry, entry => entry.id);
      for (const entry of page.records) {
        const data = entry.data();
        rows.push({
          id: entry.id,
          name: String(data.name ?? 'بدون اسم'),
          ownerId: String(data.ownerId ?? ''),
          createdAt: dateOf(data.createdAt),
          trialEndsAt: dateOf(data.trialEndsAt),
          licenseStatus: String(data.licenseStatus ?? 'trial'),
          licenseEndsAt: dateOf(data.licenseEndsAt),
          workerLimit: typeof data.workerLimit === 'number' ? data.workerLimit : 0,
        });
      }
      return { records: rows, next: page.next };
    },
    async workerCount(companyId: string): Promise<number | undefined> {
      const snapshot = await getDocsFromServer(query(collection(db, 'companies', companyId, 'members'), limit(101)));
      if (snapshot.docs.length > 100) return undefined; // refuse partial counts
      return snapshot.docs.filter(member => member.data().status === 'active' && member.data().role !== 'owner').length;
    },
    async activate(
      companyId: string, adminUid: string, months: number, workerLimit: number,
    ): Promise<void> {
      const freeUntil = new Date('2027-12-31T23:59:59+03:00');
      const start = new Date() > freeUntil ? new Date() : freeUntil;
      const ends = new Date(start);
      ends.setMonth(ends.getMonth() + months);
      await updateDoc(doc(db, 'companies', companyId), {
        licenseStatus: 'active',
        licenseEndsAt: Timestamp.fromDate(ends),
        workerLimit,
        updatedAt: serverTimestamp(),
      });
      await setDoc(doc(collection(db, 'licenseAudit')), {
        companyId, action: 'activate', months, workerLimit,
        licenseEndsAt: Timestamp.fromDate(ends),
        performedBy: adminUid, createdAt: serverTimestamp(),
      });
    },
    async pricing(): Promise<Pricing> {
      try {
        const snapshot = await getDocFromServer(doc(db, 'systemConfig', 'pricing'));
        const data = snapshot.data();
        if (!data) return DEFAULT_PRICING;
        return {
          managerMonthly: data.managerMonthly ?? DEFAULT_PRICING.managerMonthly,
          oneWorkerMonthly: data.oneWorkerMonthly ?? DEFAULT_PRICING.oneWorkerMonthly,
          twoWorkersMonthly: data.twoWorkersMonthly ?? DEFAULT_PRICING.twoWorkersMonthly,
          fiveWorkersMonthly: data.fiveWorkersMonthly ?? DEFAULT_PRICING.fiveWorkersMonthly,
          sixWorkersMonthly: typeof data.sixWorkersMonthly === 'number'
            ? data.sixWorkersMonthly : null,
        };
      } catch {
        return DEFAULT_PRICING;
      }
    },
    async savePricing(adminUid: string, pricing: Pricing): Promise<void> {
      await setDoc(doc(db, 'systemConfig', 'pricing'), {
        ...pricing, updatedBy: adminUid, updatedAt: serverTimestamp(),
      });
    },
  };
}
