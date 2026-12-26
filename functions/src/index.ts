import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';
import { randomInt, randomUUID } from 'node:crypto';
import {
  isActiveCompanyAdmin, isRecoveryCode, normalizeWhatsAppNumber,
  readRecoveryChallenge, recordRecoveryFailure, recoveryCanVerify,
  recoveryChallengeMatches, recoveryCodeDigest, recoveryPolicy,
  recoveryStateId, reserveRecoveryRequest,
  type RecoveryChallenge,
} from './recoveryPolicy';

if (getApps().length === 0) {
  initializeApp();
}

const db = getFirestore();
const auth = getAuth();
const invitationLifetimeMs = 7 * 24 * 60 * 60 * 1000;

type MemberRole = 'admin' | 'sales' | 'warehouse' | 'accounting';

function requireAuth(request: CallableRequest<unknown>) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'Anmeldung erforderlich.');
  }
  return request.auth;
}

function requireSuperAdmin(request: CallableRequest<unknown>) {
  const authContext = requireAuth(request);
  const configuredSuperAdminUid = process.env.VIT_SUPER_ADMIN_UID;
  const isConfiguredSuperAdmin = configuredSuperAdminUid === authContext.uid;
  if (authContext.token.vitSuperAdmin !== true && !isConfiguredSuperAdmin) {
    throw new HttpsError('permission-denied', 'Nur der VIT-Super-Admin darf diese Aktion ausführen.');
  }
  return authContext;
}

function assertCompanyAdmin(member: unknown): void {
  if (!isActiveCompanyAdmin(member)) {
    throw new HttpsError('permission-denied', 'Nur der aktive Firmen-Admin darf Benutzer verwalten.');
  }
}

async function requireCompanyAdmin(companyId: string, uid: string) {
  const memberSnapshot = await db.doc(`companies/${companyId}/members/${uid}`).get();
  assertCompanyAdmin(memberSnapshot.data());
  return memberSnapshot;
}

function stringValue(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new HttpsError('invalid-argument', `${field} ist erforderlich.`);
  }
  return value.trim();
}

function roleValue(value: unknown): MemberRole {
  if (value !== 'admin' && value !== 'sales' && value !== 'warehouse' && value !== 'accounting') {
    throw new HttpsError('invalid-argument', 'Ungültige Benutzerrolle.');
  }
  return value;
}

function authActionCodeSettings() {
  const continueUrl = process.env.VIT_AUTH_CONTINUE_URL;
  if (!continueUrl) {
    throw new HttpsError('failed-precondition', 'VIT_AUTH_CONTINUE_URL ist auf dem Server nicht konfiguriert.');
  }
  return {
    url: continueUrl,
    handleCodeInApp: true,
  };
}

export const createCompany = onCall(async (request) => {
  const superAdmin = requireSuperAdmin(request);
  const companyName = stringValue(request.data?.companyName, 'Firmenname');
  const adminEmail = stringValue(request.data?.adminEmail, 'Admin-E-Mail').toLowerCase();
  const adminDisplayName = stringValue(request.data?.adminDisplayName, 'Admin-Name');
  const licenseLimit = Number(request.data?.licenseLimit);

  if (!Number.isInteger(licenseLimit) || licenseLimit < 1) {
    throw new HttpsError('invalid-argument', 'Die Lizenzanzahl muss mindestens 1 sein.');
  }

  const adminUser = await auth.createUser({
    email: adminEmail,
    displayName: adminDisplayName,
    emailVerified: false,
  });
  const inviteLink = await auth.generatePasswordResetLink(adminEmail, authActionCodeSettings());
  const companyRef = db.collection('companies').doc();
  const now = FieldValue.serverTimestamp();

  await db.runTransaction(async (transaction) => {
    transaction.set(companyRef, {
      name: companyName,
      country: 'IQ',
      currency: 'IQD',
      ownerId: adminUser.uid,
      licenseLimit,
      licensesUsed: 1,
      status: 'active',
      createdAt: now,
      updatedAt: now,
      createdBy: superAdmin.uid,
    });
    transaction.set(companyRef.collection('barcodeSettings').doc('indexV1'), { ready: true });
    transaction.set(companyRef.collection('members').doc(adminUser.uid), {
      email: adminEmail,
      displayName: adminDisplayName,
      role: 'owner',
      status: 'active',
      mustChangePassword: true,
      createdAt: now,
      updatedAt: now,
    });
  });

  return { companyId: companyRef.id, adminUid: adminUser.uid, inviteLink };
});

export const createDirectMember = onCall(async (request) => {
  const authContext = requireAuth(request);
  const companyId = stringValue(request.data?.companyId, 'companyId');
  await requireCompanyAdmin(companyId, authContext.uid);

  const email = stringValue(request.data?.email, 'E-Mail').toLowerCase();
  const displayName = stringValue(request.data?.displayName, 'Name');
  const role = roleValue(request.data?.role);
  const temporaryPassword = stringValue(request.data?.temporaryPassword, 'Temporäres Passwort');
  if (temporaryPassword.length < 8) {
    throw new HttpsError('invalid-argument', 'Das temporäre Passwort muss mindestens 8 Zeichen haben.');
  }

  const companyRef = db.doc(`companies/${companyId}`);
  const userRecord = await auth.createUser({
    email,
    displayName,
    password: temporaryPassword,
    emailVerified: false,
  });

  try {
    await db.runTransaction(async (transaction) => {
      // Recheck within the mutation transaction in case membership changed
      // while the external Auth user was being created.
      const companySnapshot = await transaction.get(companyRef);
      const requester = await transaction.get(companyRef.collection('members').doc(authContext.uid));
      assertCompanyAdmin(requester.data());
      const company = companySnapshot.data();
      if (!companySnapshot.exists || company?.status !== 'active') {
        throw new HttpsError('failed-precondition', 'Die Firma ist nicht aktiv.');
      }
      if (company.licensesUsed >= company.licenseLimit) {
        throw new HttpsError('resource-exhausted', 'Keine freie Lizenz verfügbar.');
      }
      const now = FieldValue.serverTimestamp();
      transaction.update(companyRef, {
        licensesUsed: FieldValue.increment(1),
        updatedAt: now,
      });
      transaction.set(companyRef.collection('members').doc(userRecord.uid), {
        email,
        displayName,
        role,
        status: 'active',
        mustChangePassword: true,
        createdBy: authContext.uid,
        createdAt: now,
        updatedAt: now,
      });
    });
  } catch (error) {
    await auth.deleteUser(userRecord.uid);
    throw error;
  }

  return { uid: userRecord.uid };
});

export const createMemberInvitation = onCall(async (request) => {
  const authContext = requireAuth(request);
  const companyId = stringValue(request.data?.companyId, 'companyId');
  await requireCompanyAdmin(companyId, authContext.uid);

  const email = stringValue(request.data?.email, 'E-Mail').toLowerCase();
  const displayName = stringValue(request.data?.displayName, 'Name');
  const role = roleValue(request.data?.role);
  const invitationRef = db.collection(`companies/${companyId}/invitations`).doc();
  const expiresAt = Timestamp.fromMillis(Date.now() + invitationLifetimeMs);
  const userRecord = await auth.createUser({ email, displayName });
  let inviteLink: string;

  try {
    // Cleanup the Auth user if link creation itself fails as well as if the
    // member transaction fails after creation.
    inviteLink = await auth.generatePasswordResetLink(email, authActionCodeSettings());
    await db.runTransaction(async (transaction) => {
      const companyRef = db.doc(`companies/${companyId}`);
      // Recheck within the mutation transaction in case membership changed
      // while the external Auth user was being created.
      const companySnapshot = await transaction.get(companyRef);
      const requester = await transaction.get(companyRef.collection('members').doc(authContext.uid));
      assertCompanyAdmin(requester.data());
      const company = companySnapshot.data();
      if (!companySnapshot.exists || company?.status !== 'active') {
        throw new HttpsError('failed-precondition', 'Die Firma ist nicht aktiv.');
      }
      if (company.licensesUsed >= company.licenseLimit) {
        throw new HttpsError('resource-exhausted', 'Keine freie Lizenz verfügbar.');
      }
      const now = FieldValue.serverTimestamp();
      transaction.update(companyRef, {
        licensesUsed: FieldValue.increment(1),
        updatedAt: now,
      });
      transaction.set(invitationRef, {
        companyId,
        email,
        displayName,
        role,
        uid: userRecord.uid,
        status: 'pending',
        createdBy: authContext.uid,
        createdAt: now,
        expiresAt,
      });
    });
  } catch (error) {
    await auth.deleteUser(userRecord.uid);
    throw error;
  }

  return {
    invitationId: invitationRef.id,
    expiresAt: expiresAt.toDate().toISOString(),
    email,
    inviteLink,
  };
});

// Support inbox email alert: when a company writes a support message,
// queue an email to Nashwan. The mail document is sent by the Firebase
// "Trigger Email" extension, which must be installed and configured with
// an SMTP service first; SUPPORT_NOTIFY_EMAIL sets the recipient
// (default: VIT support inbox viterp.iq@outlook.com). Until then
// this only queues mail documents.
import { onDocumentCreated } from 'firebase-functions/v2/firestore';

export const notifySupportMessage = onDocumentCreated(
  'companies/{companyId}/supportMessages/{messageId}',
  async (event) => {
    const data = event.data?.data();
    if (!data || data.fromSupport === true) return;
    const recipient = process.env.SUPPORT_NOTIFY_EMAIL || 'viterp.iq@outlook.com';
    const companyName = typeof data.companyName === 'string' && data.companyName
      ? data.companyName
      : event.params.companyId;
    await db.collection('mail').add({
      to: [recipient],
      message: {
        subject: `رسالة دعم جديدة في VIT من ${companyName}`,
        text: [
          `شركة: ${companyName}`,
          `الكاتب: ${typeof data.authorName === 'string' ? data.authorName : ''}`,
          '',
          typeof data.text === 'string' ? data.text : '',
          '',
          'افتح Super Admin في VIT للرد داخل البرنامج.',
        ].join('\n'),
      },
      createdAt: FieldValue.serverTimestamp(),
    });
  },
);

// ---------------------------------------------------------------------
// WhatsApp password recovery.
//
// Activation still requires a provider account, an approved authentication
// template and WHATSAPP_PROVIDER_URL (HTTPS) + WHATSAPP_PROVIDER_TOKEN.
// Keep credentials server-side. See functions/RECOVERY_SECURITY.md for
// rollout steps (including contact verification) and operational limits.

function recoveryProvider(): { url: string; token: string } | null {
  const url = process.env.WHATSAPP_PROVIDER_URL;
  const token = process.env.WHATSAPP_PROVIDER_TOKEN;
  if (!url || !token) return null;
  try {
    if (new URL(url).protocol !== 'https:') return null;
  } catch {
    return null;
  }
  return { url, token };
}

async function findRecoveryAccount(phone: string): Promise<{ uid: string } | null> {
  const [contacts, members] = await Promise.all([
    db.collection('recoveryContacts').where('phone', '==', phone).limit(3).get(),
    db.collectionGroup('members').where('recoveryWhatsApp', '==', phone)
      .where('status', '==', 'active').limit(3).get(),
  ]);

  // A phone-only recovery request cannot safely identify which account to
  // reset if the number belongs to multiple accounts. Fail closed instead
  // of letting query order choose an unintended account.
  if (contacts.size === 3 || members.size === 3) return null;
  const uids = new Set<string>();
  for (const contact of contacts.docs) {
    const companyId = contact.data().companyId;
    if (typeof companyId !== 'string' || !companyId || companyId.includes('/')) continue;
    const membership = await db.doc(`companies/${companyId}/members/${contact.id}`).get();
    if (isActiveCompanyAdmin(membership.data())) uids.add(contact.id);
  }
  for (const member of members.docs) {
    const segments = member.ref.path.split('/');
    if (segments.length === 4 && segments[0] === 'companies' && segments[2] === 'members') {
      uids.add(member.id);
    }
  }
  if (uids.size !== 1) return null;
  const uid = uids.values().next().value;
  if (!uid) return null;
  // Do not send a code for a disabled or deleted account.
  try {
    const user = await auth.getUser(uid);
    return user.disabled || !user.email ? null : { uid };
  } catch {
    return null;
  }
}

function recoveryRef(token: string, scope: 'phone' | 'account', identity: string) {
  // Existing rules deny all client access to this server-only collection.
  return db.collection('passwordRecoveryCodes').doc(recoveryStateId(token, scope, identity));
}

function stateExpiry(now: number): Timestamp {
  // Set a collection TTL policy for this field before enabling public use.
  // Retain the rate budget even after the ten-minute challenge expires.
  return Timestamp.fromMillis(now + recoveryPolicy.stateRetentionMs);
}

async function sendWhatsAppCode(
  provider: { url: string; token: string },
  phone: string,
  code: string,
): Promise<boolean> {
  const response = await fetch(provider.url, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${provider.token}`,
    },
    body: JSON.stringify({
      to: phone,
      code,
      text: `كود التحقق لاستعادة كلمة مرور VIT هو: ${code}. صالح 10 دقائق. لا تشاركه مع أحد.`,
    }),
  });
  return response.ok;
}

export const requestWhatsAppPasswordRecovery = onCall(async (request) => {
  const phone = normalizeWhatsAppNumber(request.data?.phone);
  if (!phone) {
    throw new HttpsError('invalid-argument', 'رقم الواتساب غير صحيح.');
  }
  const provider = recoveryProvider();
  // This response depends only on service-wide configuration, never the number.
  if (!provider) return { status: 'not_configured' };

  const generic = { status: 'sent' };
  const phoneRef = recoveryRef(provider.token, 'phone', phone);
  const challengeId = randomUUID();
  try {
    // Reserve a phone request even for an unknown phone. Check this before
    // account queries, so replays don't repeatedly hit the lookup indexes.
    const reserved = await db.runTransaction(async (transaction) => {
      const current = (await transaction.get(phoneRef)).data();
      const now = Date.now();
      const budget = reserveRecoveryRequest(current?.budget, now);
      if (!budget) return false;
      transaction.set(phoneRef, { budget, reservationId: challengeId, expiresAt: stateExpiry(now) }, { merge: true });
      return true;
    });
    if (!reserved) return generic;

    const account = await findRecoveryAccount(phone);
    if (!account) return generic;

    const accountRef = recoveryRef(provider.token, 'account', account.uid);
    const code = String(randomInt(100000, 1000000));
    // Reserve the account's independent budget and publish one challenge
    // atomically. A second request cannot reset failed attempts or replace
    // a challenge during the cooldown.
    const issued = await db.runTransaction(async (transaction) => {
      const phoneState = (await transaction.get(phoneRef)).data();
      const accountState = (await transaction.get(accountRef)).data();
      const now = Date.now();
      if (phoneState?.reservationId !== challengeId || !recoveryCanVerify(phoneState?.budget, now)) return false;
      const budget = reserveRecoveryRequest(accountState?.budget, now);
      if (!budget) return false;
      const challenge: RecoveryChallenge = {
        uid: account.uid,
        id: challengeId,
        digest: recoveryCodeDigest(provider.token, phone, challengeId, code),
        expiresAtMs: now + recoveryPolicy.codeLifetimeMs,
        failedAttempts: 0,
      };
      transaction.set(accountRef, { budget, expiresAt: stateExpiry(now) }, { merge: true });
      transaction.update(phoneRef, { challenge, reservationId: null, expiresAt: stateExpiry(now) });
      return true;
    });
    if (!issued) return generic;

    let sent = false;
    try {
      sent = await sendWhatsAppCode(provider, phone, code);
    } catch {
      // Do not log provider responses, phone numbers, OTPs, or tokens.
    }
    if (!sent) {
      // Never expose delivery failures as an account-existence signal.
      // Invalidate only our own challenge, not a subsequent successful one.
      await db.runTransaction(async (transaction) => {
        const current = (await transaction.get(phoneRef)).data();
        if (current?.challenge?.id === challengeId) {
          transaction.update(phoneRef, { challenge: null });
        }
      });
      console.warn('VIT recovery: provider delivery failed');
    }
    return generic;
  } catch {
    console.warn('VIT recovery: request could not be completed');
    return generic;
  }
});

export const verifyWhatsAppPasswordRecovery = onCall(async (request) => {
  const phone = normalizeWhatsAppNumber(request.data?.phone);
  const rawCode = request.data?.code;
  const code = typeof rawCode === 'string' && rawCode.length <= 16 ? rawCode.trim() : '';
  if (!phone || !code) {
    throw new HttpsError('invalid-argument', 'أدخل الرقم وكود التحقق.');
  }
  const invalid = { status: 'invalid' };
  if (!isRecoveryCode(code)) return invalid;
  const provider = recoveryProvider();
  if (!provider) return invalid;
  const phoneRef = recoveryRef(provider.token, 'phone', phone);

  try {
    const uid = await db.runTransaction(async (transaction) => {
      const phoneState = (await transaction.get(phoneRef)).data();
      const now = Date.now();
      const challenge = readRecoveryChallenge(phoneState?.challenge, now);
      if (!challenge || !phoneState?.budget || !recoveryCanVerify(phoneState.budget, now)) return null;

      const accountRef = recoveryRef(provider.token, 'account', challenge.uid);
      const accountState = (await transaction.get(accountRef)).data();
      if (!accountState?.budget || !recoveryCanVerify(accountState.budget, now)) return null;

      if (!recoveryChallengeMatches(challenge, provider.token, phone, code)) {
        transaction.update(phoneRef, {
          budget: recordRecoveryFailure(phoneState?.budget, now),
          challenge: { ...challenge, failedAttempts: challenge.failedAttempts + 1 },
          expiresAt: stateExpiry(now),
        });
        transaction.set(accountRef, {
          budget: recordRecoveryFailure(accountState?.budget, now), expiresAt: stateExpiry(now),
        }, { merge: true });
        return null;
      }

      // Consume in the same transaction that checks the code. Concurrent
      // calls cannot both receive the UID from a previously used challenge.
      transaction.update(phoneRef, { challenge: null, expiresAt: stateExpiry(now) });
      return challenge.uid;
    });
    if (!uid) return invalid;

    // A changed contact, disabled account or ambiguous mapping cannot be
    // reset using an old challenge. Revalidate after consuming the code.
    const account = await findRecoveryAccount(phone);
    if (account?.uid !== uid) return invalid;
    const user = await auth.getUser(uid);
    if (user.disabled || !user.email) return invalid;
    const resetLink = await auth.generatePasswordResetLink(user.email);
    return { status: 'verified', resetLink };
  } catch {
    console.warn('VIT recovery: verification could not be completed');
    return invalid;
  }
});

// Finance v2 is opt-in per company and fails closed before cutover.
import { makeFinanceCallable } from './financeCommands';
export const financialCommand = makeFinanceCallable(db);
import {makeStockSnapshotCallable} from './stockOperations';
export const stockOperationSnapshot = makeStockSnapshotCallable(db);
