export type ImageKind = 'product' | 'logo';
export type InputMime = 'image/jpeg' | 'image/png' | 'image/webp';
export type OutputMime = 'image/jpeg' | 'image/png';
export type Dimensions = { width: number; height: number };
export type EncodeRequest = Dimensions & { mime: OutputMime; quality: number };
export type EncodedImage<T> = Dimensions & {
  payload: T;
  bytes: number;
  mime: OutputMime;
  dispose: () => void;
};

export const MAX_INPUT_BYTES = 40 * 1024 * 1024;
export const MAX_INPUT_PIXELS = 60_000_000;
export const IMAGE_LIMITS = {
  product: { maxBytes: 200 * 1024, maxEdge: 1200, minEdge: 480 },
  logo: { maxBytes: 600 * 1024, maxEdge: 1600, minEdge: 640 },
} as const;

export const compressionError = (kind: ImageKind) => new Error(kind === 'logo'
  ? 'تعذر تجهيز اللوجو بحجم وجودة مناسبين للطباعة. اختر لوجو أبسط أو أصغر؛ لم يُرفع الملف الأصلي.'
  : 'تعذر ضغط الصورة بحجم وجودة مناسبين. اختر صورة أصغر أو مختلفة؛ لم تُرفع الصورة الأصلية.');

export function imageMime(bytes: Uint8Array): InputMime | undefined {
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v)) return 'image/png';
  if (bytes.length >= 12 && [82, 73, 70, 70].every((v, i) => bytes[i] === v)
      && [87, 69, 66, 80].every((v, i) => bytes[i + 8] === v)) return 'image/webp';
  return undefined;
}

export function requireInputMime(bytes: Uint8Array): InputMime {
  const mime = imageMime(bytes);
  if (!mime) throw new Error('يجب اختيار صورة JPEG أو PNG أو WebP صالحة.');
  return mime;
}

export function validateInputBytes(bytes: number): void {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_INPUT_BYTES) {
    throw new Error('ملف الصورة فارغ أو يتجاوز 40 ميغابايت. اختر صورة أصغر.');
  }
}

export function fitDimensions(source: Dimensions, edge: number): Dimensions {
  const scale = Math.min(1, edge / Math.max(source.width, source.height));
  return { width: Math.max(1, Math.round(source.width * scale)), height: Math.max(1, Math.round(source.height * scale)) };
}

export function compressionRequests(kind: ImageKind, source: Dimensions, inputMime: InputMime): EncodeRequest[] {
  if (!Number.isSafeInteger(source.width) || !Number.isSafeInteger(source.height) ||
      source.width <= 0 || source.height <= 0 || source.width * source.height > MAX_INPUT_PIXELS) {
    throw new Error('أبعاد الصورة غير صالحة أو كبيرة جداً. اختر صورة أصغر.');
  }
  const limits = IMAGE_LIMITS[kind];
  const mime: OutputMime = kind === 'logo' && inputMime !== 'image/jpeg' ? 'image/png' : 'image/jpeg';
  // A transparent PNG/WebP logo stays lossless PNG; photographic JPEG logos
  // can be encoded at high quality, without inventing alpha or cropping.
  const qualities = mime === 'image/png' ? [1] : kind === 'logo'
    ? [0.94, 0.88, 0.8] : [0.9, 0.82, 0.72, 0.62];
  const first = Math.min(limits.maxEdge, Math.max(source.width, source.height));
  const min = Math.min(first, limits.minEdge);
  const requests: EncodeRequest[] = [];
  let previous = '';
  for (let edge = first;; edge = Math.max(min, Math.floor(edge * 0.8))) {
    const dims = fitDimensions(source, edge);
    const key = `${dims.width}:${dims.height}`;
    if (key !== previous) {
      for (const quality of qualities) requests.push({ ...dims, mime, quality });
      previous = key;
    }
    if (edge === min) break;
  }
  return requests;
}

/** All attempts originate from the decoded source, never the previous lossy output.
 * Reject over-budget, mislabeled and unexpected-size candidates. The original is never returned. */
export async function encodeWithinBudget<T>(
  kind: ImageKind, source: Dimensions, inputMime: InputMime,
  encode: (request: EncodeRequest) => Promise<EncodedImage<T>>,
): Promise<EncodedImage<T>> {
  for (const request of compressionRequests(kind, source, inputMime)) {
    const candidate = await encode(request);
    if (candidate.mime === request.mime && Number.isSafeInteger(candidate.bytes) &&
        candidate.bytes > 0 && candidate.bytes <= IMAGE_LIMITS[kind].maxBytes &&
        candidate.width === request.width && candidate.height === request.height) {
      return candidate;
    }
    candidate.dispose();
  }
  throw compressionError(kind);
}

/** Guarantee temporary output cleanup on upload success AND upload failure.
 * This is the only handoff used by product and logo storage adapters. */
export async function uploadCompressedImage<T, R>(
  prepare: () => Promise<EncodedImage<T>>, upload: (image: T, mime: OutputMime) => PromiseLike<R>,
): Promise<R> {
  const compressed = await prepare();
  try {
    return await upload(compressed.payload, compressed.mime);
  } finally {
    compressed.dispose();
  }
}
