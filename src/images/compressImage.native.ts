import type { ImagePickerAsset } from 'expo-image-picker';
import { ImageManipulator, SaveFormat, type ImageRef, type ImageManipulatorContext } from 'expo-image-manipulator';
import { File } from 'expo-file-system';
import {
  compressionError, encodeWithinBudget, IMAGE_LIMITS, imageMime, requireInputMime, validateInputBytes,
  type EncodedImage, type ImageKind,
} from './compressionPolicy';

async function header(file: File): Promise<Uint8Array> {
  const handle = file.open();
  try { return await handle.readBytes(12); } finally { handle.close(); }
}

function cleanup(file: File): void {
  try { if (file.exists) file.delete(); } catch { /* best-effort local cache cleanup */ }
}

export async function compressSelectedImage(asset: ImagePickerAsset, kind: ImageKind): Promise<EncodedImage<string>> {
  let sourceContext: ImageManipulatorContext | undefined;
  let baseImage: ImageRef | undefined;
  try {
    // ImagePicker returns a local file; never submit asset.uri directly to Firebase.
    if (asset.fileSize !== undefined) validateInputBytes(asset.fileSize);
    const original = new File(asset.uri);
    validateInputBytes(original.size);
    const mime = requireInputMime(await header(original));
    const maxEdge = IMAGE_LIMITS[kind].maxEdge;
    // Decode at a bounded size first so even modern camera images don't require
    // retaining a full-resolution bitmap in memory.
    sourceContext = ImageManipulator.manipulate(asset.uri, { maxWidth: maxEdge, maxHeight: maxEdge });
    baseImage = await sourceContext.renderAsync();
    const base = baseImage;
    return await encodeWithinBudget(kind, { width: base.width, height: base.height }, mime, async request => {
      let context: ImageManipulatorContext | undefined;
      let resized: ImageRef | undefined;
      let temporary: File | undefined;
      try {
        if (request.width !== base.width || request.height !== base.height) {
          context = ImageManipulator.manipulate(base);
          context.resize({ width: request.width, height: request.height });
          resized = await context.renderAsync();
        }
        const image = resized ?? base;
        const result = await image.saveAsync({ compress: request.quality,
          format: request.mime === 'image/png' ? SaveFormat.PNG : SaveFormat.JPEG });
        // The source is not owned by us and must never be deleted or uploaded.
        if (result.uri === asset.uri) throw compressionError(kind);
        temporary = new File(result.uri);
        const actualMime = imageMime(await header(temporary));
        if (actualMime !== request.mime) throw compressionError(kind);
        const file = temporary;
        const output = { payload: result.uri, mime: request.mime, bytes: file.size,
          width: result.width, height: result.height, dispose: () => cleanup(file) };
        temporary = undefined; // ownership transferred to policy/uploader
        return output;
      } finally {
        if (temporary) cleanup(temporary);
        resized?.release();
        context?.release();
      }
    });
  } catch (error) {
    if (error instanceof Error && /[\u0600-\u06FF]/.test(error.message)) throw error;
    throw compressionError(kind);
  } finally {
    baseImage?.release();
    sourceContext?.release();
  }
}
