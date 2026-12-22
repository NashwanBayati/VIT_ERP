import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut as firebaseSignOut,
  updateProfile,
} from 'firebase/auth';
import { getFirebaseAuth } from './firebase';

export type AuthUser = {
  uid: string;
  email: string | null;
  phoneNumber: string | null;
};

export function subscribeAuth(listener: (user: AuthUser | null) => void): () => void {
  return onAuthStateChanged(getFirebaseAuth(), (user) => {
    listener(user ? { uid: user.uid, email: user.email, phoneNumber: user.phoneNumber } : null);
  });
}

export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  const result = await signInWithEmailAndPassword(getFirebaseAuth(), email, password);
  return {
    uid: result.user.uid,
    email: result.user.email,
    phoneNumber: result.user.phoneNumber,
  };
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<AuthUser> {
  const result = await createUserWithEmailAndPassword(getFirebaseAuth(), email, password);
  await updateProfile(result.user, { displayName });
  return {
    uid: result.user.uid,
    email: result.user.email,
    phoneNumber: result.user.phoneNumber,
  };
}

/** Owner password reset: Firebase emails a reset link to the shop
 * owner's real email address. Workers have no real email (synthetic
 * worker-ID address), so they recover via manager/new invitation or
 * the WhatsApp recovery flow instead. */
export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(getFirebaseAuth(), email.trim());
}

export async function signOut(): Promise<void> {
  await firebaseSignOut(getFirebaseAuth());
}
