import test from 'node:test';
import assert from 'node:assert/strict';
import { barcodeKey, cleanBarcode, gtin14 } from '../src/barcode/barcodeModel.ts';
test('valid EAN/UPC variants share a key and raw strings retain leading zeros', () => {
  assert.equal(gtin14('036000291452'), '00036000291452');
  assert.equal(barcodeKey('036000291452'), barcodeKey('0036000291452'));
  assert.equal(barcodeKey('036000291453'), 'raw_303336303030323931343533');
  assert.equal(cleanBarcode(' 000001\r\n'), '000001');
  assert.notEqual(barcodeKey('000001'), barcodeKey('1'));
  assert.equal(barcodeKey('ABC/ع'), 'raw_4142432FD8B9');
  assert.throws(() => cleanBarcode('a\nb'));
});
