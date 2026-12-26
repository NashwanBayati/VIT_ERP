const test=require('node:test');
const assert=require('node:assert/strict');
const {parseFinanceCommand,canExecuteFinance,returnAmounts,refundStatus,ensureCreditLimit,saleBalance}=require('../lib/financePolicy.js');
const base={companyId:'shop',requestId:'request-1234567890'};
const sale={...base,kind:'sale',warehouseId:'ware',items:[{productId:'item',quantity:1}],discount:0,paidAmount:0,paymentMethod:'debt',invoiceDate:'2026-12-26',customerId:'customer'};
test('input is strict, cannot inject cross-company or arbitrary IDs and requires stable retry ID',()=>{
  assert.equal(parseFinanceCommand(sale).items[0].warehouseId,'ware');
  for(const patch of [{companyId:'companies/other'},{requestId:'short'},{invoiceDate:'2026-02-30'},{paidAmount:1},{discount:-1},{items:[{productId:'a',quantity:0}]},{items:[{productId:'a',quantity:1},{productId:'a',quantity:1}]},{dueDate:'2026-12-25'}])assert.throws(()=>parseFinanceCommand({...sale,...patch}));
  assert.throws(()=>parseFinanceCommand({...base,kind:'collect',saleId:'invoice',amount:1,method:'debt'}));
});
test('roles fail closed and refunds/returns need administrator',()=>{
  const sales={status:'active',role:'sales'};
  assert.equal(canExecuteFinance(sales,'sale'),true);
  assert.equal(canExecuteFinance(sales,'return'),false);
  assert.equal(canExecuteFinance({...sales,permissions:{sales:false}},'collect'),false);
  assert.equal(canExecuteFinance({status:'active',role:'warehouse'},'stock'),true);
  assert.equal(canExecuteFinance({status:'inactive',role:'owner'},'refund'),false);
  assert.equal(canExecuteFinance({status:'active',role:'admin'},'refund'),true);
});
test('return cancels unpaid balance; received money becomes pending refund, never a presumed refund',()=>{
  assert.deepEqual(returnAmounts({total:120,paidAmount:0,remainingAmount:120}),{total:120,receivableCancelled:120,refundDue:0,refundedAmount:0,refundStatus:'not_required'});
  assert.deepEqual(returnAmounts({total:120,paidAmount:60,remainingAmount:60}),{total:120,receivableCancelled:60,refundDue:60,refundedAmount:0,refundStatus:'pending'});
  assert.deepEqual(returnAmounts({total:120,paidAmount:120,remainingAmount:0}),{total:120,receivableCancelled:0,refundDue:120,refundedAmount:0,refundStatus:'pending'});
  assert.equal(refundStatus(120,50),'partial');assert.equal(refundStatus(120,120),'completed');
  assert.throws(()=>refundStatus(120,121));assert.throws(()=>saleBalance({total:120,paidAmount:80,remainingAmount:30}));
});
test('credit ceilings count outstanding plus new debt, never silently cap',()=>{
  assert.doesNotThrow(()=>ensureCreditLimit(undefined,1000,1000));
  assert.doesNotThrow(()=>ensureCreditLimit(100,50,50));
  assert.throws(()=>ensureCreditLimit(100,50,51));
  assert.throws(()=>ensureCreditLimit(0,0,1));
  assert.throws(()=>ensureCreditLimit(Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,1));
});
