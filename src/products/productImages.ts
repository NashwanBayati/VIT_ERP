import { getBlob, getStorage, ref, uploadBytes, deleteObject } from 'firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getFirebaseApp } from '../firebase';

import { compressSelectedImage } from '../images/compressImage';
import { uploadCompressedImage } from '../images/compressionPolicy';

// Existing images still use the legacy read limit.
const maxBytes = 5 * 1024 * 1024;
const path = (companyId: string, productId: string, imageId: string) =>
  `companies/${companyId}/productImages/${productId}/${imageId}`;

export async function uploadProductImage(companyId: string, productId: string, imageId: string, asset: ImagePickerAsset): Promise<void> {
  await uploadCompressedImage(() => compressSelectedImage(asset, 'product'), (blob, mime) =>
    uploadBytes(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)), blob, { contentType: mime }));
}

export async function loadProductImage(companyId: string, productId: string, imageId: string): Promise<{ uri: string; dispose: () => void }> {
  const blob = await getBlob(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)), maxBytes);
  const uri = URL.createObjectURL(blob);
  return { uri, dispose: () => URL.revokeObjectURL(uri) };
}

export async function deleteProductImage(companyId: string, productId: string, imageId: string): Promise<void> {
  await deleteObject(ref(getStorage(getFirebaseApp()), path(companyId, productId, imageId)));
}
