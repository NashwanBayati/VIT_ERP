import { deleteObject, getStorage, putFile, ref, writeToFile } from '@react-native-firebase/storage';
import { File, Paths } from 'expo-file-system';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getApp } from '@react-native-firebase/app';

const maxBytes = 5 * 1024 * 1024;
const path = (companyId: string, productId: string, imageId: string) =>
  `companies/${companyId}/productImages/${productId}/${imageId}`;

export async function uploadProductImage(companyId: string, productId: string, imageId: string, asset: ImagePickerAsset): Promise<void> {
  if (!asset.mimeType || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType)) {
    throw new Error('يجب اختيار صورة JPEG أو PNG أو WebP.');
  }
  if (asset.fileSize !== undefined && (!asset.fileSize || asset.fileSize > maxBytes)) {
    throw new Error('يجب ألا يتجاوز حجم الصورة 5 ميغابايت.');
  }
  await putFile(ref(getStorage(getApp()), path(companyId, productId, imageId)), asset.uri, { contentType: asset.mimeType });
}

export async function loadProductImage(companyId: string, productId: string, imageId: string): Promise<{ uri: string; dispose: () => void }> {
  const file = new File(Paths.cache, `vit-product-${companyId}-${productId}-${imageId}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  try {
    await writeToFile(ref(getStorage(getApp()), path(companyId, productId, imageId)), file.uri);
    return { uri: file.uri, dispose: () => { if (file.exists) file.delete(); } };
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}

export async function deleteProductImage(companyId: string, productId: string, imageId: string): Promise<void> {
  await deleteObject(ref(getStorage(getApp()), path(companyId, productId, imageId)));
}
