import type { Firestore } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';
import {
  collection, doc, getDocFromServer, getDocsFromServer, limit, orderBy, query,
  runTransaction, serverTimestamp, setDoc, Timestamp, updateDoc,
} from './firestoreApi';
import {
  ALL_PERMISSIONS, normalizePermissions, roleForPermissions,
  type MemberRole, type Permissions,
} from './permissions';

export type Member = {
  id: string;
  displayName: string;
  email?: string;
  workerId?: string;
  role: MemberRole;
  status: 'active' | 'inactive';
  permissions: Permissions;
};

export type Invitation = {
  id: string;
  displayName: string;
  workerId?: string;
  role: string;
  permissions: Permissions;
  status: 'pending' | 'accepted' | 'cancelled' | 'expired';
  expiresAt?: Date;
  createdAt?: Date;
};

export type CompanyProfile = {
  name: string;
  logoUrl: string;
  phone: string;
  email: string;
  address: string;
  /** WhatsApp number registered for password-recovery verification.
   * Stored normalised (9647xxxxxxxxx) in the private profile and in
   * recoveryContacts/{uid} for the server-side recovery function. */
  recoveryWhatsApp: string;
};

/** Normalise an Iraqi WhatsApp number to 9647xxxxxxxxx digits.
 * Accepts 0770..., +964770..., 964770..., 00964770... Returns '' if
 * the number does not look like an Iraqi mobile. */
export function normalizeWhatsApp(raw: string): string {
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('00964')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `964${digits.slice(1)}`;
  return /^9647[0-9]{9}$/.test(digits) ? digits : '';
}

export type InviteRef = { companyId: string; token: string; workerId?: string };

export class CompanyValidationError extends Error {}

const INVITE_DAYS = 7;

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toDate(value: unknown): Date | undefined {
  const stamp = value as { toDate?: () => Date } | undefined;
  return typeof stamp?.toDate === 'function' ? stamp.toDate() : undefined;
}

function memberFrom(id: string, data: Record<string, unknown>): Member {
  const role = (['owner', 'admin', 'sales', 'warehouse', 'accounting'].includes(String(data.role))
    ? data.role : 'sales') as MemberRole;
  return {
    id,
    displayName: text(data.displayName) || 'بدون اسم',
    email: text(data.email) || undefined,
    workerId: text(data.workerId) || undefined,
    role,
    status: data.status === 'inactive' ? 'inactive' : 'active',
    permissions: normalizePermissions(role, data.permissions),
  };
}

/** Parse an invite link (…/invite?company=…&token=…) or a pasted code. */
export function parseInvite(raw: string): InviteRef | null {
  const value = raw.trim();
  if (!value) return null;
  const companyMatch = value.match(/[?&]company=([^&\s]+)/);
  const tokenMatch = value.match(/[?&]token=([^&\s]+)/);
  const workerMatch = value.match(/[?&]wid=([^&\s]+)/);
  if (companyMatch && tokenMatch) {
    return {
      companyId: decodeURIComponent(companyMatch[1]),
      token: decodeURIComponent(tokenMatch[1]),
      workerId: workerMatch ? decodeURIComponent(workerMatch[1]) : undefined,
    };
  }
  // Pasted code format: companyId.token
  const code = value.match(/^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{16,})$/);
  if (code) return { companyId: code[1], token: code[2] };
  return null;
}

export function inviteLink(invite: InviteRef): string {
  const queryString = `company=${encodeURIComponent(invite.companyId)}&token=${encodeURIComponent(invite.token)}${invite.workerId ? `&wid=${encodeURIComponent(invite.workerId)}` : ''}`;
  const location = (globalThis as { location?: { origin: string; pathname: string } }).location;
  if (location?.origin) {
    const base = location.pathname.startsWith('/VIT_ERP') ? '/VIT_ERP' : '';
    return `${location.origin}${base}/invite?${queryString}`;
  }
  return `vit://invite?${queryString}`;
}

/** Worker ID/username login: internally a Firebase Auth account whose
 * email is derived from the worker ID, so the worker only ever types
 * their ID + the password they chose. No shared password, no real email. */
export function workerLoginEmail(workerId: string): string {
  return `${workerId.trim().toLowerCase()}@workers.vit-erp.app`;
}

export function isWorkerLoginEmail(email: string | null | undefined): boolean {
  return !!email && email.endsWith('@workers.vit-erp.app');
}

function generateWorkerId(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let suffix = '';
  for (let i = 0; i < 8; i += 1) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `VIT-${suffix}`;
}

export function createCompanyRepository(db: Firestore) {
  const companyDoc = (companyId: string) => doc(db, 'companies', companyId);
  const memberDoc = (companyId: string, userId: string) =>
    doc(db, 'companies', companyId, 'members', userId);
  const privateProfileDoc = (companyId: string) =>
    doc(db, 'companies', companyId, 'private', 'profile');

  return {
    async myMember(companyId: string, userId: string): Promise<Member | null> {
      const snapshot = await getDocFromServer(memberDoc(companyId, userId));
      return snapshot.exists() ? memberFrom(userId, snapshot.data()) : null;
    },

    /** Company a worker was linked to by an accepted invitation, if any. */
    async linkedCompanyId(userId: string): Promise<string | null> {
      const snapshot = await getDocFromServer(doc(db, 'users', userId));
      const companyId = snapshot.exists() ? text(snapshot.data().companyId) : '';
      return companyId && !companyId.includes('/') ? companyId : null;
    },

    async companyTrialEndsAt(companyId: string): Promise<Date | undefined> {
      const snapshot = await getDocFromServer(companyDoc(companyId));
      return snapshot.exists() ? toDate(snapshot.data().trialEndsAt) : undefined;
    },

    async branding(companyId: string): Promise<{ name: string; logoUrl: string }> {
      const snapshot = await getDocFromServer(companyDoc(companyId));
      const data = snapshot.exists() ? snapshot.data() : {};
      return { name: text(data.name), logoUrl: text(data.logoUrl) };
    },

    async profile(companyId: string, options?: { requireLive?: boolean }): Promise<CompanyProfile> {
      const privateRequest = getDocFromServer(privateProfileDoc(companyId));
      const [company, priv] = await Promise.all([
        getDocFromServer(companyDoc(companyId)),
        options?.requireLive ? privateRequest : privateRequest.catch(() => null),
      ]);
      if (options?.requireLive && (!company.exists() || company.metadata.fromCache
        || company.metadata.hasPendingWrites || !priv || priv.metadata.fromCache || priv.metadata.hasPendingWrites)) {
        throw new Error('Company setup status requires an up-to-date connection');
      }
      const data = company.exists() ? company.data() : {};
      const privateData = priv?.exists() ? priv.data() : {};
      return {
        name: text(data.name),
        logoUrl: text(data.logoUrl),
        phone: text(privateData.phone),
        email: text(privateData.email),
        address: text(privateData.address),
        recoveryWhatsApp: text(privateData.recoveryWhatsApp),
      };
    },

    async saveProfile(companyId: string, profile: CompanyProfile, uid?: string): Promise<void> {
      const name = profile.name.trim();
      if (!name) throw new CompanyValidationError('أدخل اسم الشركة.');
      const logoUrl = profile.logoUrl.trim();
      if (logoUrl && !/^https:\/\//.test(logoUrl)) {
        throw new CompanyValidationError('رابط اللوغو يجب أن يبدأ بـ https://');
      }
      const recoveryWhatsApp = profile.recoveryWhatsApp.trim()
        ? normalizeWhatsApp(profile.recoveryWhatsApp)
        : '';
      if (profile.recoveryWhatsApp.trim() && !recoveryWhatsApp) {
        throw new CompanyValidationError('رقم واتساب التحقق غير صحيح. اكتبه مثل 07701234567.');
      }
      await runTransaction(db, async (transaction) => {
        transaction.update(companyDoc(companyId), {
          name, logoUrl, updatedAt: serverTimestamp(),
        });
        transaction.set(privateProfileDoc(companyId), {
          phone: profile.phone.trim(),
          email: profile.email.trim(),
          address: profile.address.trim(),
          recoveryWhatsApp,
          updatedAt: serverTimestamp(),
        });
        if (uid) {
          // Server-only lookup for WhatsApp password recovery: the
          // recovery Cloud Function finds the account by this number.
          // Rules let only the account owner write their own contact.
          transaction.set(doc(db, 'recoveryContacts', uid), {
            phone: recoveryWhatsApp,
            companyId,
            role: 'owner',
            updatedAt: serverTimestamp(),
          });
        }
      });
    },

    /** Confirm the existing first-run flag without writing any business
     * profile fields. Only a verified pending owner can finish remotely. */
    async finishOwnerSetup(companyId: string, userId: string): Promise<void> {
      await runTransaction(db, async (transaction) => {
        const [company, member] = await Promise.all([
          transaction.get(companyDoc(companyId)), transaction.get(memberDoc(companyId, userId)),
        ]);
        const data = company.data();
        const account = member.data();
        if (!company.exists() || !member.exists() || data?.ownerId !== userId
          || account?.role !== 'owner' || account?.status !== 'active') {
          throw new CompanyValidationError('هذا الإعداد لصاحب الشركة فقط.');
        }
        if (data.onboardingStatus !== 'pending') return;
        const name = text(data.name).trim();
        if (!name || name === 'شركة تجريبية') {
          throw new CompanyValidationError('احفظ اسم شركتك الحقيقي أولاً.');
        }
        transaction.update(companyDoc(companyId), {
          onboardingStatus: 'completed', onboardingStep: 3, updatedAt: serverTimestamp(),
        });
      });
    },

  /** Save first-run guide progress together with the profile fields the
     * owner entered in that step, so closing the app resumes where they left. */
    async saveOnboarding(
      companyId: string,
      progress: { step: number; status: 'pending' | 'completed' | 'skipped' },
      profile: CompanyProfile,
    ): Promise<void> {
      const name = profile.name.trim();
      if (!name) throw new CompanyValidationError('أدخل اسم الشركة.');
      await runTransaction(db, async (transaction) => {
        transaction.update(companyDoc(companyId), {
          name,
          onboardingStep: Math.min(3, Math.max(0, Math.floor(progress.step))),
          onboardingStatus: progress.status,
          updatedAt: serverTimestamp(),
        });
        transaction.set(privateProfileDoc(companyId), {
          phone: profile.phone.trim(),
          email: profile.email.trim(),
          address: profile.address.trim(),
          recoveryWhatsApp: normalizeWhatsApp(profile.recoveryWhatsApp ?? ''),
          updatedAt: serverTimestamp(),
        });
      });
    },

    async listMembers(companyId: string, options?: { requireLive?: boolean }): Promise<Member[]> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies', companyId, 'members'), limit(100),
      ));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Membership setup status requires an up-to-date connection');
      }
      return snapshot.docs.map((item) => memberFrom(item.id, item.data()));
    },

    async listInvitations(companyId: string, options?: { requireLive?: boolean }): Promise<Invitation[]> {
      const snapshot = await getDocsFromServer(query(
        collection(db, 'companies', companyId, 'invitations'),
        orderBy('createdAt', 'desc'), limit(50),
      ));
      if (options?.requireLive && (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites)) {
        throw new Error('Invitation setup status requires an up-to-date connection');
      }
      return snapshot.docs.map((item) => {
        const data = item.data();
        const expiresAt = toDate(data.expiresAt);
        const status = data.status === 'accepted' || data.status === 'cancelled'
          ? data.status
          : expiresAt && expiresAt.getTime() < Date.now() ? 'expired' : 'pending';
        return {
          id: item.id,
          displayName: text(data.displayName) || 'بدون اسم',
          workerId: text(data.workerId) || undefined,
          role: text(data.role),
          permissions: normalizePermissions(text(data.role), data.permissions),
          status,
          expiresAt,
          createdAt: toDate(data.createdAt),
        };
      });
    },

    async createInvitation(
      companyId: string,
      createdBy: string,
      displayName: string,
      permissions: Permissions,
      makeAdmin = false,
      recoveryWhatsAppRaw = '',
    ): Promise<InviteRef> {
      const name = displayName.trim();
      if (!name) throw new CompanyValidationError('أدخل اسم العامل.');
      if (!Object.values(permissions).some(Boolean)) {
        throw new CompanyValidationError('اختر صلاحية واحدة على الأقل للعامل.');
      }
      // Firestore auto-id: 20 random alphanumeric chars, used as the secret token.
      const ref = doc(collection(db, 'companies', companyId, 'invitations'));
      const expiresAt = Timestamp.fromMillis(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000);
      const workerId = generateWorkerId();
      const recoveryWhatsApp = recoveryWhatsAppRaw.trim()
        ? normalizeWhatsApp(recoveryWhatsAppRaw)
        : '';
      if (recoveryWhatsAppRaw.trim() && !recoveryWhatsApp) {
        throw new CompanyValidationError('رقم واتساب العامل غير صحيح. اكتبه مثل 07701234567.');
      }
      await setDoc(ref, {
        displayName: name,
        workerId,
        recoveryWhatsApp,
        role: makeAdmin ? 'admin' : roleForPermissions(permissions),
        permissions: makeAdmin ? { ...ALL_PERMISSIONS } : permissions,
        status: 'pending',
        createdBy,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        expiresAt,
      });
      return { companyId, token: ref.id, workerId };
    },

    async cancelInvitation(companyId: string, invitationId: string): Promise<void> {
      await updateDoc(doc(db, 'companies', companyId, 'invitations', invitationId), {
        status: 'cancelled', updatedAt: serverTimestamp(),
      });
    },

    async setMemberStatus(
      companyId: string, memberId: string, status: 'active' | 'inactive',
    ): Promise<void> {
      await updateDoc(memberDoc(companyId, memberId), {
        status, updatedAt: serverTimestamp(),
      });
    },

    async updateMemberPermissions(
      companyId: string, memberId: string, permissions: Permissions,
    ): Promise<void> {
      await updateDoc(memberDoc(companyId, memberId), {
        permissions,
        role: roleForPermissions(permissions),
        updatedAt: serverTimestamp(),
      });
    },

    /**
     * Accept an invitation in one transaction: consume the invitation,
     * create the member with exactly the invited permissions, and link the
     * user account to this company. Firestore rules re-check all of it.
     */
    async acceptInvitation(
      invite: InviteRef,
      user: { uid: string; email: string | null },
    ): Promise<Member> {
      const invitationRef = doc(db, 'companies', invite.companyId, 'invitations', invite.token);
      const memberRef = memberDoc(invite.companyId, user.uid);
      const userRef = doc(db, 'users', user.uid);
      return runTransaction(db, async (transaction) => {
        const [invitation, existing] = await Promise.all([
          transaction.get(invitationRef),
          transaction.get(memberRef),
        ]);
        if (existing.exists() && existing.data().status === 'active') {
          return memberFrom(user.uid, existing.data());
        }
        if (!invitation.exists()) {
          throw new CompanyValidationError('رابط الدعوة غير صحيح. اطلب رابطاً جديداً من صاحب المحل.');
        }
        const data = invitation.data();
        const expiresAt = toDate(data.expiresAt);
        if (data.status !== 'pending' || (expiresAt && expiresAt.getTime() < Date.now())) {
          throw new CompanyValidationError('هذه الدعوة منتهية أو مستخدمة. اطلب دعوة جديدة من صاحب المحل.');
        }
        const permissions = normalizePermissions(text(data.role), data.permissions);
        const invitedRole = ['admin', 'sales', 'warehouse', 'accounting'].includes(text(data.role))
          ? text(data.role) : roleForPermissions(permissions);
        const memberData = {
          displayName: text(data.displayName) || 'عامل',
          workerId: text(data.workerId),
          recoveryWhatsApp: text(data.recoveryWhatsApp),
          email: user.email ?? '',
          role: invitedRole,
          permissions,
          status: 'active',
          invitationId: invite.token,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        transaction.set(memberRef, memberData);
        transaction.update(invitationRef, {
          status: 'accepted',
          acceptedBy: user.uid,
          acceptedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        transaction.set(userRef, {
          companyId: invite.companyId,
          updatedAt: serverTimestamp(),
        });
        return memberFrom(user.uid, { ...memberData, createdAt: undefined, updatedAt: undefined });
      });
    },
  };
}

export function companyRepository() {
  return createCompanyRepository(getFirebaseDb());
}
