import { getBlob, getStorage, ref, uploadBytes, deleteObject } from 'firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getFirebaseApp } from '../firebase';

const maxBytes = 5 * 1024 * 1024;
const path = (companyId: string, productId: string, imageId: string) =>
  `companies/${companyId}/productImages/${productId}/${imageId}`;

export async function uploadProductImage(companyId: string, productId: string, imageId: string, asset: ImagePickerAsset): Promise<void> {
  if (!asset.mimeType || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType)) {
    throw new Error('يجب اختيار صورة JPEG أو PNG أو WebP.');
  }
  const blob = asset.file ?? await (await fetch(asset.uri)).blob();
  if (!blob.size || blob.size > maxBytes) throw new Error('يجب ألا يتجاوز حجم الصورة 5 ميغابايت.');
  await uploadBytes(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)), blob, { contentType: asset.mimeType });
}

export async function loadProductImage(companyId: string, productId: string, imageId: string): Promise<{ uri: string; dispose: () => void }> {
  const blob = await getBlob(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)), maxBytes);
  const uri = URL.createObjectURL(blob);
  return { uri, dispose: () => URL.revokeObjectURL(uri) };
}

export async function deleteProductImage(companyId: string, productId: string, imageId: string): Promise<void> {
  await deleteObject(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)));
}
