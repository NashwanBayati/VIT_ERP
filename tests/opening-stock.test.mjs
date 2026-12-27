import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyProduct, validateOpeningStock } from '../src/products/productModel.ts';
const input = { ...emptyProduct(), name: 'Test', unit: 'box' };
test('optional opening stock validates numeric, warehouse and type', () => {
  assert.equal(validateOpeningStock(input), undefined);
  assert.equal(validateOpeningStock(input, { warehouseId: '', quantity: '' }), undefined);
  assert.deepEqual(validateOpeningStock(input, { warehouseId: 'w1', quantity: '١٢' }), { warehouseId: 'w1', quantity: 12 });
  for (const quantity of ['', '0', '-1', '1.5', '9007199254740992']) assert.throws(() => validateOpeningStock(input, { warehouseId: 'w1', quantity }));
  assert.throws(() => validateOpeningStock(input, { warehouseId: '../other', quantity: '1' }));
  assert.throws(() => validateOpeningStock({ ...input, itemType: 'service' }, { warehouseId: 'w1', quantity: '1' }));
  assert.throws(() => validateOpeningStock({ ...input, status: 'inactive' }, { warehouseId: 'w1', quantity: '1' }));
});
