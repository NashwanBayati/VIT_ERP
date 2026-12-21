import { doc, getDocFromServer } from 'firebase/firestore';
import { getFirebaseDb } from '../firebase';

export async function hasDemoCompanyAccess(): Promise<boolean> {
  try {
    const company = await getDocFromServer(doc(getFirebaseDb(), 'companies', 'nashwan90-demo'));
    return company.exists() && company.data().status === 'active';
  } catch (error: unknown) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'permission-denied') {
      return false;
    }
    throw error;
  }
}
