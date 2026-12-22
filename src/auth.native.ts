import {
  getAuth,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut as firebaseSignOut,
  updateProfile,
  type User,
} from '@react-native-firebase/auth';
import { getApp } from '@react-native-firebase/app';

export type AuthUser = {
  uid: string;
  email: string | null;
  phoneNumber: string | null;
};

function mapUser(user: User): AuthUser {
  return {
    uid: user.uid,
    email: user.email,
    phoneNumber: user.phoneNumber,
  };
}

export function subscribeAuth(listener: (user: AuthUser | null) => void): () => void {
  return onAuthStateChanged(getAuth(getApp()), (user) => {
    listener(user ? mapUser(user) : null);
  });
}

export async function signInWithEmail(email: string, password: string): Promise<AuthUser> {
  const result = await signInWithEmailAndPassword(getAuth(getApp()), email, password);
  return mapUser(result.user);
}

export async function registerWithEmail(
  email: string,
  password: string,
  displayName: string,
): Promise<AuthUser> {
  const result = await createUserWithEmailAndPassword(getAuth(getApp()), email, password);
  if (displayName.trim()) {
    await updateProfile(result.user, { displayName: displayName.trim() });
  }
  return mapUser(result.user);
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(getAuth(getApp()), email.trim());
}

export async function signOut(): Promise<void> {
  await firebaseSignOut(getAuth(getApp()));
}
