import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyForm, validateMasterForm } from '../src/masterData/definitions';

test('requires a customer name without inventing account balances', () => {
  assert.throws(() => validateMasterForm('customers', emptyForm('customers')), /الاسم/);
  assert.deepEqual(validateMasterForm('customers', {
    status: 'active', name: ' متجر ', phoneNumber: ' 077 ', address: ' بغداد ',
  }), {
    status: 'active', name: 'متجر', phoneNumber: '077', address: 'بغداد',
    email: '', businessName: '', customerCategory: '', notes: '',
  });
});

test('accepts optional customer details and validates the credit limit', () => {
  const form = {
    status: 'active' as const, name: 'عميل', email: 'shop@example.invalid',
    businessName: 'متجر', customerCategory: 'جملة', notes: 'ملاحظة', creditLimit: '١٠٠٠',
  };
  assert.equal(validateMasterForm('customers', form).creditLimit, 1000);
  assert.throws(() => validateMasterForm('customers', { ...form, creditLimit: '-1' }));
  assert.throws(() => validateMasterForm('customers', { ...form, email: 'invalid' }));
  assert.equal('creditLimit' in validateMasterForm('customers', { ...form, creditLimit: '' }), false);
});

test('validates product prices and Arabic digits as safe non-negative integers', () => {
  const form = {
    status: 'active' as const, name: 'منتج', sku: 'A', barcode: '', unit: 'قطعة',
    purchasePrice: '١٠٠٠', salePrice: '۱۵۰۰', minimumStock: '٢',
  };
  assert.deepEqual(validateMasterForm('products', form), {
    ...form, purchasePrice: 1000, salePrice: 1500, minimumStock: 2,
  });
  assert.throws(() => validateMasterForm('products', { ...form, salePrice: '1.5' }));
  assert.throws(() => validateMasterForm('products', { ...form, salePrice: '-1' }));
  assert.throws(() => validateMasterForm('products', { ...form, salePrice: '9007199254740992' }));
});

test('requires a warehouse code and bounds field lengths', () => {
  assert.throws(() => validateMasterForm('warehouses', { status: 'active', name: 'مخزن', code: ' ' }));
  assert.throws(() => validateMasterForm('suppliers', { status: 'active', name: 'x'.repeat(121) }));
});
