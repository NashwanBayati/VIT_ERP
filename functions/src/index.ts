import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { HttpsError, onCall, type CallableRequest } from 'firebase-functions/v2/https';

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

async function requireCompanyAdmin(companyId: string, uid: string) {
  const memberSnapshot = await db.doc(`companies/${companyId}/members/${uid}`).get();
  const role = memberSnapshot.data()?.role;
  if (!memberSnapshot.exists || (role !== 'owner' && role !== 'admin')) {
    throw new HttpsError('permission-denied', 'Nur der Firmen-Admin darf Benutzer verwalten.');
  }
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
      const companySnapshot = await transaction.get(companyRef);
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
  const inviteLink = await auth.generatePasswordResetLink(email, authActionCodeSettings());

  try {
    await db.runTransaction(async (transaction) => {
      const companyRef = db.doc(`companies/${companyId}`);
      const companySnapshot = await transaction.get(companyRef);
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
// (Nashwan's Hotmail). Until then this only queues mail documents.
import { onDocumentCreated } from 'firebase-functions/v2/firestore';

export const notifySupportMessage = onDocumentCreated(
  'companies/{companyId}/supportMessages/{messageId}',
  async (event) => {
    const data = event.data?.data();
    if (!data || data.fromSupport === true) return;
    const recipient = process.env.SUPPORT_NOTIFY_EMAIL;
    if (!recipient) {
      console.warn('SUPPORT_NOTIFY_EMAIL is not configured; support email not queued.');
      return;
    }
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
