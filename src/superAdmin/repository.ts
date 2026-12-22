import { getFirebaseDb } from '../firebase';
import {
  collection, doc, getDocFromServer, getDocsFromServer, limit, orderBy, query,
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
    async companies(): Promise<CompanyLicense[]> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies'), orderBy('createdAt', 'desc'), limit(200),
      ));
      const rows: CompanyLicense[] = [];
      for (const entry of snapshot.docs) {
        const data = entry.data();
        let workerCount: number | undefined;
        try {
          const members = await getDocsFromServer(query(
            collection(db, 'companies', entry.id, 'members'), limit(100),
          ));
          workerCount = members.docs.filter(
            (member) => member.data().status === 'active' && member.data().role !== 'owner',
          ).length;
        } catch { workerCount = undefined; }
        rows.push({
          id: entry.id,
          name: String(data.name ?? 'بدون اسم'),
          ownerId: String(data.ownerId ?? ''),
          createdAt: dateOf(data.createdAt),
          trialEndsAt: dateOf(data.trialEndsAt),
          licenseStatus: String(data.licenseStatus ?? 'trial'),
          licenseEndsAt: dateOf(data.licenseEndsAt),
          workerLimit: typeof data.workerLimit === 'number' ? data.workerLimit : 0,
          workerCount,
        });
      }
      return rows;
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
