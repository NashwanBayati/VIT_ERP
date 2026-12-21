import { doc, getDocFromServer, getFirestore } from '@react-native-firebase/firestore';

export async function hasDemoCompanyAccess(): Promise<boolean> {
  try {
    const company = await getDocFromServer(doc(getFirestore(), 'companies', 'nashwan90-demo'));
    return company.exists() && company.data()?.status === 'active';
  } catch (error: unknown) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error.code === 'permission-denied' || error.code === 'firestore/permission-denied')
    ) {
      return false;
    }
    throw error;
  }
}
