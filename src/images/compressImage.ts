import type { ImagePickerAsset } from 'expo-image-picker';
import {
  compressionError, encodeWithinBudget, imageMime, requireInputMime, validateInputBytes,
  type EncodedImage, type ImageKind,
} from './compressionPolicy';

/** Encode the selected browser image locally before any Firebase upload. */
export async function compressSelectedImage(asset: ImagePickerAsset, kind: ImageKind): Promise<EncodedImage<Blob>> {
  let sourceUrl: string | undefined;
  let canvas: HTMLCanvasElement | undefined;
  try {
    if (asset.fileSize !== undefined) validateInputBytes(asset.fileSize);
    const source = asset.file ?? await (await fetch(asset.uri)).blob();
    validateInputBytes(source.size);
    const mime = requireInputMime(new Uint8Array(await source.slice(0, 12).arrayBuffer()));
    sourceUrl = URL.createObjectURL(source);
    const image = new Image();
    image.src = sourceUrl;
    await image.decode();
    canvas = document.createElement('canvas');
    const target = canvas;
    const ctx = target.getContext('2d');
    if (!ctx) throw compressionError(kind);
    return await encodeWithinBudget(kind, { width: image.naturalWidth, height: image.naturalHeight }, mime, async request => {
      target.width = request.width;
      target.height = request.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      // Transparent product artwork is composited on white for JPEG. Logos use
      // PNG where alpha might be present, so the transparent background remains.
      if (request.mime === 'image/jpeg') {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, target.width, target.height);
      }
      ctx.drawImage(image, 0, 0, target.width, target.height);
      const blob = await new Promise<Blob>((resolve, reject) =>
        target.toBlob(result => result ? resolve(result) : reject(compressionError(kind)), request.mime, request.quality));
      if (blob.type !== request.mime || imageMime(new Uint8Array(await blob.slice(0, 12).arrayBuffer())) !== request.mime) {
        throw compressionError(kind);
      }
      return { payload: blob, mime: request.mime, bytes: blob.size,
        width: target.width, height: target.height, dispose: () => undefined };
    });
  } catch (error) {
    if (error instanceof Error && /[\u0600-\u06FF]/.test(error.message)) throw error;
    throw compressionError(kind);
  } finally {
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  }
}
