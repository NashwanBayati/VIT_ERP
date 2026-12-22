import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getFirebaseApp } from '../firebase';

const maxBytes = 5 * 1024 * 1024;

/** Upload the company logo to Firebase Storage; returns its https URL. */
export async function uploadCompanyLogo(
  companyId: string,
  asset: ImagePickerAsset,
): Promise<string> {
  if (!asset.mimeType || !['image/jpeg', 'image/png', 'image/webp'].includes(asset.mimeType)) {
    throw new Error('يجب اختيار صورة JPEG أو PNG أو WebP.');
  }
  const blob = asset.file ?? await (await fetch(asset.uri)).blob();
  if (!blob.size || blob.size > maxBytes) {
    throw new Error('يجب ألا يتجاوز حجم اللوجو 5 ميغابايت.');
  }
  const imageId = Array.from({ length: 20 }, () =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[
      Math.floor(Math.random() * 62)
    ]).join('');
  const logoRef = ref(
    getStorage(getFirebaseApp()),
    `companies/${companyId}/logo/${imageId}`,
  );
  await uploadBytes(logoRef, blob, { contentType: asset.mimeType });
  return getDownloadURL(logoRef);
}
