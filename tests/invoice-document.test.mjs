import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  customerDocumentName, invoiceAmounts, invoicePaperProfile,
  isTemporaryInvoice, linkedCreditNote, renderInvoiceHtml,
} from '../src/sales/invoiceDocument.ts';
import { collectSalesCsvPages, invoiceCsvDefaultRange, makeSalesCsv, safeCsvCell, validateSalesCsvRange } from '../src/sales/salesCsv.ts';

const original = {
  id:'sale-a', invoiceNumber:'INV-1003', customerId:'customer-a', customerName:'عميل <script>alert(1)</script>',
  customerPhone:'07700000000', invoiceDate:new Date('2026-12-25T21:00:00Z'),
  dueDate:new Date('2027-01-01T21:00:00Z'), warehouseName:'Internal warehouse',
  items:[{productId:'hidden-1',productName:'مصباح LED',unit:'قطعة',quantity:2,unitPrice:15000,discount:1000,total:29000,unitCost:5678},
    {productId:'hidden-2',productName:'كابل <img>',unit:'قطعة',quantity:3,unitPrice:4000,discount:0,total:12000,unitCost:2345}],
  subtotal:42000,discount:3000,total:39000,paidAmount:30000,remainingAmount:9000,paymentMethod:'cash',
  note:'ملاحظة <b>تجريبية</b>',status:'posted',sellerIdentity:{name:'المتجر الأصلي',logoUrl:'https://example.test/logo.png',publicAddress:'عنوان الفاتورة العام',publicPhone:'+9647000000000'},
};
const current = {name:'المتجر الحالي',logoUrl:'https://example.test/new.png',recoveryPhone:'private recovery',phone:'private phone',address:'private address'};
const linked = { id:'cn-1', saleId:'sale-a', invoiceNumber:'INV-1003', creditNumber:'CRN-1003', total:39000,
  receivableCancelled:9000, refundDue:30000, refundedAmount:10000, refundStatus:'partial', createdAt:new Date('2026-12-26T10:00:00Z') };

test('professional A4 shows original billing identity, escaped public text and stored discounts/date accurately without costs, recovery or internal data', () => {
  const html = renderInvoiceHtml(original, 'a4', current);
  assert.match(html,/dir="rtl"/); assert.match(html,/size:A4 portrait/); assert.match(html,/table-header-group/); assert.match(html,/break-inside:avoid/);
  assert.match(html,/المتجر الأصلي/); assert.doesNotMatch(html,/المتجر الحالي/); assert.match(html,/عنوان الفاتورة العام/);
  assert.match(html,/26\/12\/2026/); assert.match(html,/02\/01\/2027/); assert.match(html,/خصم الأصناف/); assert.match(html,/خصم الفاتورة/);
  for(const amount of ['42,000','29,000','12,000','1,000','2,000','39,000','30,000','9,000']) assert.ok(html.includes(amount));
  assert.match(html,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/); assert.match(html,/&lt;img&gt;/); assert.match(html,/&lt;b&gt;تجريبية&lt;\/b&gt;/);
  for(const secret of ['<script>', '5678','5,678','2345','2,345','hidden-1','Internal warehouse','private recovery','private phone','private address','07700000000']) assert.equal(html.includes(secret),false,secret);
  assert.equal(invoiceAmounts(original).splitValid,true);
});

test('legacy seller fallback is visibly not historical; unsafe logo URLs omitted and no customer/payment conflation', () => {
  const legacy = {...original,sellerIdentity:undefined,customerId:undefined,customerName:'زبون نقدي',paymentMethod:'transfer'};
  const html = renderInvoiceHtml(legacy,'a4',{...current,logoUrl:'javascript:alert(1)'});
  assert.match(html,/المتجر الحالي/); assert.match(html,/لم تُحفظ هوية البائع تاريخياً/); assert.match(html,/بدون عميل مسجل/);
  assert.match(html,/طريقة الدفع عند الإصدار/); assert.match(html,/تحويل/); assert.doesNotMatch(html,/javascript:alert|زبون نقدي|private address/);
  assert.equal(customerDocumentName({...legacy,customerId:'actual',customerName:'زبون نقدي'}),'زبون نقدي');
  assert.doesNotMatch(renderInvoiceHtml({...legacy,sellerIdentity:{name:'متجر',logoUrl:'https://user:pass@example.test/x'}},'a4'),/user:pass/);
});

test('thermal profiles use actual 58/80mm width, narrow monochrome list (not an A4 table), and print preview guidance', () => {
  for(const paper of ['58','80']) {
    const profile = invoicePaperProfile(paper,original);
    assert.equal(profile.widthMm,Number(paper)); assert.equal(profile.widthPt,Math.round(Number(paper)*72/25.4));
    const html = renderInvoiceHtml(original,paper,current,'sale',true);
    assert.ok(html.includes(`size:${paper}mm ${profile.heightMm}mm`)); assert.match(html,/margin:3mm/);
    assert.match(html,/receipt-item/); assert.doesNotMatch(html,/<table /); assert.match(html,/vit-print-button/);
    assert.match(html,/اختر ورق رول/); assert.match(html,/طباعة \/ حفظ PDF/);
  }
  assert.deepEqual(invoicePaperProfile('a4',original),{widthMm:210,heightMm:297,marginMm:12,widthPt:595,heightPt:842});
  const long = {...original, items:Array.from({length:80},()=>original.items[0])};
  assert.ok(invoicePaperProfile('58',long).heightMm > invoicePaperProfile('58',original).heightMm);
});

test('temporary and cancelled documents never claim final payment or collectible balance; draft cannot be shared', () => {
  const draft={...original,invoiceNumber:'TMP-TEST',queuedOffline:true,status:'draft'};
  assert.equal(isTemporaryInvoice(draft),true);
  const html=renderInvoiceHtml(draft,'80');
  assert.match(html,/مسودة مؤقتة/); assert.match(html,/لا يثبت دفعاً نهائياً/); assert.doesNotMatch(html,/المتبقي للتحصيل|مدفوعة جزئياً|تاريخ الاستحقاق/);
  const service = readFileSync(new URL('../src/sales/invoicePrint.ts', import.meta.url), 'utf8');
  assert.match(service,/if \(isTemporaryInvoice\(invoice\)\) throw/); assert.doesNotMatch(service,/wa\.me|Linking\.openURL/);
  const cancelled=renderInvoiceHtml({...original,status:'cancelled'},'a4');
  assert.match(cancelled,/ملغاة/); assert.match(cancelled,/غير قابلة للتحصيل/); assert.doesNotMatch(cancelled,/المتبقي للتحصيل|تاريخ الاستحقاق/);
});

test('returned legacy invoice is nonpayable and refund remains unknown; mismatched or unlinked credit cannot print', () => {
  const old={...original,status:'returned'};
  const html=renderInvoiceHtml(old,'a4');
  assert.match(html,/مرتجعة/); assert.match(html,/حالة ردّ المبلغ غير موثقة/); assert.doesNotMatch(html,/المتبقي للتحصيل|المبلغ المسترد المسجل/);
  for (const invalid of [{...linked,saleId:'other'}, {...linked,refundedAmount:35000}, {...linked,refundStatus:'completed'}]) {
    const bad={...old,creditNote:invalid}; assert.equal(linkedCreditNote(bad),undefined); assert.throws(()=>renderInvoiceHtml(bad,'a4',current,'credit'));
  }
});

test('credit note is distinct and only reports explicit linked refund facts, with remaining refund not payable by customer', () => {
  const returned={...original,status:'returned',creditNote:linked};
  const html=renderInvoiceHtml(returned,'a4',current,'credit');
  assert.equal(linkedCreditNote(returned),linked); assert.match(html,/إشعار دائن/); assert.match(html,/CRN-1003/); assert.match(html,/INV-1003/);
  assert.match(html,/المبلغ المسترد المسجل/); assert.match(html,/10,000/); assert.match(html,/المتبقي للردّ/); assert.match(html,/20,000/);
  assert.match(html,/ردّ جزئي مسجل/); assert.match(html,/خصم الفاتورة/); assert.doesNotMatch(html,/المتبقي للتحصيل|مكتمل حسب/);
  const sale=renderInvoiceHtml(returned,'a4',current); assert.match(sale,/إشعار الإرجاع المرتبط/); assert.doesNotMatch(sale,/المبلغ المسترد المسجل/);
});

test('inconsistent legacy line data is flagged: no fabricated invoice discount split, stored figures preserved', () => {
  const bad={...original,items:[{...original.items[0],total:28000},original.items[1]]};
  const html=renderInvoiceHtml(bad,'a4'); assert.equal(invoiceAmounts(bad).warning,true);
  assert.match(html,/غير متطابقة بالكامل/); assert.match(html,/28,000/); assert.match(html,/إجمالي الخصم المسجل/); assert.doesNotMatch(html,/خصم الفاتورة/);
});

test('later payments preserve the stored original payment amount and distinguish cumulative paid amount', () => {
  const html = renderInvoiceHtml({...original, initialPaidAmount: 10000},'a4');
  assert.match(html,/المدفوع عند الإصدار/); assert.match(html,/10,000/); assert.match(html,/المدفوع حتى الآن/); assert.match(html,/30,000/);
  assert.doesNotMatch(renderInvoiceHtml({...original, initialPaidAmount: 40000},'a4'),/المدفوع عند الإصدار/);
});

test('CSV cells prevent formula execution while preserving quotes, Arabic names and amounts', () => {
  for(const value of ['=HYPERLINK("x")',' +1','\tCMD','\r@BAD','\u200f=BAD','−normal','＝formula']) {
    if(value==='−normal') continue;
    assert.ok(safeCsvCell(value).startsWith('"\''),value);
  }
  assert.equal(safeCsvCell('عميل "تجريبي"'),'"عميل ""تجريبي"""'); assert.equal(safeCsvCell(39000),'"39000"');
});

test('CSV validates civil dates, uses Baghdad invoice-date range incl >50 records, marks returned noncollectible, omits undated explicitly', () => {
  assert.deepEqual(invoiceCsvDefaultRange(new Date('2026-12-25T21:00:00Z')),{from:'2026-12-01',to:'2026-12-26'});
  for(const [a,b] of [['2026-02-31','2026-03-01'],['2026-12-30','2026-12-26']]) assert.throws(()=>validateSalesCsvRange(a,b));
  const fixtures=Array.from({length:70},(_,i)=>({id:String(i),data:{...original,invoiceNumber:`INV-${i}`,customerName:i===0?'=BAD':'عميل',status:i===0?'returned':'posted'}}));
  fixtures.push({id:'outside',data:{...original, invoiceNumber:'OUTSIDE',invoiceDate:new Date('2026-11-30T12:00:00Z')}});
  fixtures.push({id:'undated',data:{...original,invoiceNumber:'UNDATED',invoiceDate:undefined,createdAt:undefined}});
  const result=makeSalesCsv(fixtures,{from:'2026-12-26',to:'2026-12-26'});
  assert.equal(result.count,70);assert.equal(result.undated,1);assert.match(result.csv,/\uFEFF/);assert.match(result.csv,/مرتجعة \(غير مستحقة\)/);assert.match(result.csv,/"'=BAD"/);
  assert.doesNotMatch(result.csv,/OUTSIDE|UNDATED|07700000000|5678/);
  const returned=result.csv.split('\r\n').find(row=>row.includes('INV-0'));assert.match(returned,/"9000","","نقدي"/);
  assert.throws(()=>makeSalesCsv([fixtures[0],fixtures[0]],{from:'2026-12-26',to:'2026-12-26'}));
});

test('complete page collection follows cursors and fails on duplicates/invalid cursors or interrupted reads', async () => {
  const record=id=>({id,data:{}});
  const seen=[]; const result=await collectSalesCsvPages(async cursor=>{seen.push(cursor);return cursor===undefined?{records:[record('a'),record('b')],nextId:'b'}:{records:[record('c')],nextId:null};});
  assert.deepEqual(seen,[undefined,'b']);assert.equal(result.length,3);
  await assert.rejects(collectSalesCsvPages(async cursor=>cursor===undefined?{records:[record('a')],nextId:'a'}:{records:[record('a')],nextId:null}));
  await assert.rejects(collectSalesCsvPages(async()=>({records:[],nextId:'a'})));
  await assert.rejects(collectSalesCsvPages(async cursor=>{if(cursor)throw new Error('offline');return{records:[record('a')],nextId:'a'};}));
});
