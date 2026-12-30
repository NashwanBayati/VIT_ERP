import {
  deleteObject, getDownloadURL, getStorage, ref, putFile,
} from '@react-native-firebase/storage';
import type { ImagePickerAsset } from 'expo-image-picker';
import { getApp } from '@react-native-firebase/app';

import { compressSelectedImage } from '../images/compressImage.native';
import { uploadCompressedImage } from '../images/compressionPolicy';

const path = (companyId: string, productId: string, imageId: string) =>
  `companies/${companyId}/productImages/${productId}/${imageId}`;

export async function uploadProductImage(
  companyId: string, productId: string, imageId: string, asset: ImagePickerAsset,
): Promise<void> {
  await uploadCompressedImage(() => compressSelectedImage(asset, 'product'), async (uri, mime) =>
    await putFile(ref(getStorage(getApp()), path(companyId, productId, imageId)), uri, { contentType: mime }));
}

export async function loadProductImage(
  companyId: string, productId: string, imageId: string,
): Promise<{ uri: string; dispose: () => void }> {
  const uri = await getDownloadURL(
    ref(getStorage(getApp()), path(companyId, productId, imageId)),
  );
  return { uri, dispose: () => undefined };
}

export async function deleteProductImage(
  companyId: string, productId: string, imageId: string,
): Promise<void> {
  await deleteObject(ref(getStorage(getApp()), path(companyId, productId, imageId)));
}
