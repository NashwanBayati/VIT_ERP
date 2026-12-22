import {
  deleteObject, getDownloadURL, getStorage, ref, putFile,
} from '@react-native-firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getFirebaseApp } from '../firebase';

const maxBytes = 5 * 1024 * 1024;
const path = (companyId: string, productId: string, imageId: string) =>
  `companies/${companyId}/productImages/${productId}/${imageId}`;

export async function uploadProductImage(
  companyId: string, productId: string, imageId: string, asset: ImagePickerAsset,
): Promise<void> {
  if (!asset.mimeType || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType)) {
    throw new Error('يجب اختيار صورة JPEG أو PNG أو WebP.');
  }
  if (asset.fileSize && asset.fileSize > maxBytes) {
    throw new Error('يجب ألا يتجاوز حجم الصورة 5 ميغابايت.');
  }
  await putFile(
    ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)),
    asset.uri,
    { contentType: asset.mimeType },
  );
}

export async function loadProductImage(
  companyId: string, productId: string, imageId: string,
): Promise<{ uri: string; dispose: () => void }> {
  const uri = await getDownloadURL(
    ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)),
  );
  return { uri, dispose: () => undefined };
}

export async function deleteProductImage(
  companyId: string, productId: string, imageId: string,
): Promise<void> {
  await deleteObject(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)));
}
