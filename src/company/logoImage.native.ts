import { getDownloadURL, getStorage, ref, putFile } from '@react-native-firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getApp } from '@react-native-firebase/app';

import { compressSelectedImage } from '../images/compressImage.native';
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
    getStorage(getApp()),
    `companies/${companyId}/logo/${imageId}`,
  );
  await uploadCompressedImage(() => compressSelectedImage(asset, 'logo'), async (uri, mime) =>
    await putFile(logoRef, uri, { contentType: mime }));
  return getDownloadURL(logoRef);
}
