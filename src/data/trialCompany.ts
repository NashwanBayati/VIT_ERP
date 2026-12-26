import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import { doc, getDocFromServer, runTransaction, serverTimestamp, Timestamp } from './trialFirestore';

const trialDurationSeconds = 30 * 24 * 60 * 60;
// Nashwan's launch offer: free use through the whole of 2027.
// Single place to change the exact free-until date.
export const FREE_UNTIL = new Date('2027-12-31T23:59:59+03:00');
export type OwnerSetup = { companyName?: string; username?: string };
export type TrialCompany = {
  companyId: string; trialEndsAt: Date; companyName: string;
  ownerUsername?: string; onboardingStatus: 'pending' | 'completed' | 'skipped';
  onboardingStep: number;
};

function isPermissionDenied(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error.code === 'permission-denied' || error.code === 'firestore/permission-denied');
}

function trialCompanyFromData(companyId: string, userId: string, data: Record<string, unknown>): TrialCompany {
  if (data.ownerId !== userId || data.status !== 'active' || !(data.trialEndsAt instanceof Timestamp)) {
    throw new Error('Invalid trial company');
  }
  return {
    companyId, trialEndsAt: data.trialEndsAt.toDate(),
    companyName: typeof data.name === 'string' && data.name.trim() ? data.name : 'شركة تجريبية',
    ownerUsername: typeof data.ownerUsername === 'string' ? data.ownerUsername : undefined,
    // Companies created before first-run onboarding have no fields: do not
    // interrupt existing owners with the new-company guide.
    onboardingStatus: data.onboardingStatus === 'pending' ? 'pending'
      : data.onboardingStatus === 'skipped' ? 'skipped' : 'completed',
    onboardingStep: typeof data.onboardingStep === 'number'
      ? Math.min(3, Math.max(0, Math.floor(data.onboardingStep))) : 0,
  };
}

export async function ensureTrialCompany(db: Firestore, userId: string, setup?: OwnerSetup): Promise<TrialCompany> {
  if (!userId || userId.includes('/')) throw new Error('Invalid user identifier');
  const companyId = `trial_${userId}`;
  const company = doc(db, 'companies', companyId);
  const member = doc(db, 'companies', companyId, 'members', userId);
  const config = doc(db, 'systemConfig', 'trialWindow');
  try {
    const snapshot = await getDocFromServer(company);
    if (!snapshot.exists()) throw new Error('Company is unavailable');
    return trialCompanyFromData(companyId, userId, snapshot.data());
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
  }

  try {
    const trialEndsAt = await runTransaction(db, async (transaction) => {
      const settings = await transaction.get(config);
      const startedAt = settings.data()?.startedAt;
      if (!(startedAt instanceof Timestamp)) throw new Error('Trial period has not been configured');
      const configEnd = new Timestamp(startedAt.seconds + trialDurationSeconds, startedAt.nanoseconds);
      const freeEnd = Timestamp.fromDate(FREE_UNTIL);
      const endsAt = freeEnd.toMillis() > configEnd.toMillis() ? freeEnd : configEnd;
      transaction.set(company, {
        name: setup?.companyName?.trim().slice(0, 120) || 'شركة تجريبية',
        ...(setup?.username ? { ownerUsername: setup.username } : {}),
        onboardingStatus: 'pending', onboardingStep: 0,
        country: 'IQ', currency: 'IQD', ownerId: userId,
        licenseLimit: 1, licensesUsed: 1, status: 'active',
        trialStartedAt: startedAt, trialEndsAt: endsAt,
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
      transaction.set(doc(db, 'companies', companyId, 'barcodeSettings', 'indexV1'), { ready: true });
      transaction.set(member, {
        displayName: setup?.companyName?.trim().slice(0, 120) || 'صاحب الشركة', role: 'owner', status: 'active',
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });
      return endsAt.toDate();
    });
    return {
      companyId, trialEndsAt,
      companyName: setup?.companyName?.trim().slice(0, 120) || 'شركة تجريبية',
      ownerUsername: setup?.username, onboardingStatus: 'pending', onboardingStep: 0,
    };
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    const snapshot = await getDocFromServer(company);
    if (!snapshot.exists()) throw error;
    return trialCompanyFromData(companyId, userId, snapshot.data());
  }
}

export function getTrialCompany(userId: string, setup?: OwnerSetup): Promise<TrialCompany> {
  return ensureTrialCompany(getFirebaseDb(), userId, setup);
}
