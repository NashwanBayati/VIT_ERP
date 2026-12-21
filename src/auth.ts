import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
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

export async function signOut(): Promise<void> {
  await firebaseSignOut(getFirebaseAuth());
}
