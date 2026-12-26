import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayCustomerName, paymentValidation, mergeRows } from '../src/sales/salesUxModel.ts';

test('anonymous cash is a display-only legacy sentinel, not a payment method or customer record', () => {
  assert.equal(displayCustomerName({ customerName: 'زبون نقدي' }), 'بدون عميل مسجل');
  assert.equal(displayCustomerName({ customerId: 'customer-1', customerName: 'زبون نقدي' }), 'زبون نقدي');
  assert.equal(displayCustomerName({ customerName: 'اسم تاريخي' }), 'اسم تاريخي');
});
test('anonymous identity permits fully settled cash or transfers independently', () => {
  for (const method of ['cash', 'transfer']) assert.equal(paymentValidation({ mode:'anonymous',customerId:'',total:1000,paid:1000,method }),null);
  assert.ok(paymentValidation({mode:'anonymous',customerId:'',total:1000,paid:500,method:'cash'}));
});
test('registered mode requires a selected record and rejects overpayment and inconsistent no-payment entry', () => {
  const input={ mode:'registered', customerId:'c1', total:1000, paid:300, method:'transfer' };
  assert.equal(paymentValidation(input),null);
  assert.ok(paymentValidation({...input,customerId:''}));
  assert.ok(paymentValidation({...input,paid:1100}));
  assert.ok(paymentValidation({...input,method:'debt'}));
  assert.ok(paymentValidation({...input,paid:0,method:'cash'}));
  assert.equal(paymentValidation({...input,paid:0,method:'debt'}),null);
});
test('paged records merge by ID without duplicate select targets', () => {
  assert.deepEqual(mergeRows([{id:'a',n:1},{id:'b',n:2}],[{id:'a',n:3},{id:'c',n:4}]),[{id:'a',n:3},{id:'b',n:2},{id:'c',n:4}]);
});
test('a paid draft still requires an explicitly selected tender',()=>{
  assert.match(paymentValidation({mode:'anonymous',customerId:'',total:100,paid:100}),/طريقة الدفع/);
});
