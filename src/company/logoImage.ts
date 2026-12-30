import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getFirebaseApp } from '../firebase';

import { compressSelectedImage } from '../images/compressImage';
import { uploadCompressedImage } from '../images/compressionPolicy';

/** Upload the company logo to Firebase Storage; returns its https URL. */
export async function uploadCompanyLogo(
  companyId: string,
  asset: ImagePickerAsset,
): Promise<string> {
  const imageId = Array.from({ length: 20 }, () =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[
      Math.floor(Math.random() * 62)
    ]).join('');
  const logoRef = ref(
    getStorage(getFirebaseApp()),
    `companies/${companyId}/logo/${imageId}`,
  );
  await uploadCompressedImage(() => compressSelectedImage(asset, 'logo'), (blob, mime) =>
    uploadBytes(logoRef, blob, { contentType: mime }));
  return getDownloadURL(logoRef);
}
