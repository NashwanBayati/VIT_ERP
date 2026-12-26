/** Preserve the product's actual code as text. Valid GS1 GTINs share a
 * padded 14-digit key; non-GS1/custom codes are exact UTF-8 byte keys. */
export function cleanBarcode(value: string): string {
  const clean = value.trim();
  if (clean.length > 80 || /[\u0000-\u001f\u007f]/.test(clean)) {
    throw new Error('الباركود غير صالح أو أطول من 80 حرفاً.');
  }
  return clean;
}
export function gtin14(value: string): string | null {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(value)) return null;
  const code = value.padStart(14, '0');
  const sum = [...code].reduce((total, digit, index) => total + Number(digit) * (index % 2 === 0 ? 3 : 1), 0);
  return sum % 10 === 0 ? code : null;
}
export function barcodeKey(value: string): string {
  const raw = cleanBarcode(value);
  if (!raw) return '';
  const gtin = gtin14(raw);
  if (gtin) return 'gtin_' + gtin;
  const encoded = encodeURIComponent(raw);
  let hex = '';
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') { hex += encoded.slice(i + 1, i + 3); i += 2; }
    else hex += encoded.charCodeAt(i).toString(16).padStart(2, '0').toUpperCase();
  }
  return 'raw_' + hex;
}
export class BarcodeConflictError extends Error {}
export class BarcodeMigrationError extends Error {}
