import { getApp } from '@react-native-firebase/app';
import { getAuth } from '@react-native-firebase/auth';
import { getFirestore } from '@react-native-firebase/firestore';

export function getFirebaseApp() {
  return getApp();
}

export function getFirebaseAuth() {
  return getAuth(getFirebaseApp());
}

export function getFirebaseDb() {
  // React Native Firebase enables Firestore offline persistence by default
  // on Android/iPhone: cached reads and queued writes sync on reconnect.
  return getFirestore(getFirebaseApp());
}
