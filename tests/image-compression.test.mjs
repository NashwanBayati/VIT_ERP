import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  compressionRequests, encodeWithinBudget, IMAGE_LIMITS, fitDimensions, imageMime, requireInputMime,
  validateInputBytes, MAX_INPUT_BYTES, uploadCompressedImage,
} from '../src/images/compressionPolicy.ts';

test('photo dimensions remain proportional, limited, and never upsized; retry starts at highest resolution and quality', () => {
  const requests = compressionRequests('product', { width: 4032, height: 3024 }, 'image/png');
  assert.deepEqual(requests[0], { width: 1200, height: 900, quality: 0.9, mime: 'image/jpeg' });
  assert.equal(requests[1].width,1200);
  assert.ok(requests[1].quality < requests[0].quality);
  for (const request of requests) {
    assert.ok(Math.max(request.width, request.height) <= 1200);
    assert.ok(Math.abs(request.width * 3 / 4 - request.height) < 1);
    assert.equal(request.mime,'image/jpeg');
  }
  assert.deepEqual(fitDimensions({width:200,height:100},1200),{width:200,height:100});
  assert.equal(compressionRequests('product',{width:200,height:100},'image/jpeg').length,4);
  assert.throws(() => compressionRequests('product',{width:0,height:100},'image/png'));
  assert.throws(() => compressionRequests('product',{width:100_000,height:100_000},'image/png'));
});

test('logo alpha-capable sources are preserved via lossless PNG, with a larger print-quality budget', () => {
  for (const type of ['image/png','image/webp']) {
    const plan=compressionRequests('logo',{width:3000,height:1500},type);
    assert.deepEqual(plan[0], {width:1600,height:800,mime:'image/png',quality:1});
    for (const req of plan) { assert.equal(req.mime,'image/png'); assert.equal(req.quality,1); }
    assert.ok(Math.max(...plan.map(p=>p.width)) <= 1600);
  }
  const opaque = compressionRequests('logo',{width:2000,height:2000},'image/jpeg');
  assert.equal(opaque[0].quality,0.94);
  assert.equal(opaque[0].mime,'image/jpeg');
  assert.ok(IMAGE_LIMITS.logo.maxBytes > IMAGE_LIMITS.product.maxBytes);
});

test('signature validation uses actual bytes and rejects mislabeled/nonimage content; bound source bytes', () => {
  for (const [mime,bytes] of [
    ['image/jpeg',[255,216,255]],
    ['image/png',[137,80,78,71,13,10,26,10]],
    ['image/webp',[82,73,70,70,0,0,0,0,87,69,66,80]],
  ]) assert.equal(requireInputMime(new Uint8Array(bytes)),mime);
  assert.equal(imageMime(new Uint8Array([37,80,68,70])),undefined);
  assert.throws(() => requireInputMime(new Uint8Array([37,80,68,70])));
  assert.throws(() => validateInputBytes(0));
  assert.throws(() => validateInputBytes(MAX_INPUT_BYTES+1));
  assert.doesNotThrow(() => validateInputBytes(MAX_INPUT_BYTES));
});

test('retry checks actual bytes and dimensions, discards rejected candidates, and keeps winner until upload ends', async () => {
  const disposed=[]; let attempts=0; const original={width:4000,height:3000};
  const image = await encodeWithinBudget('product',original,'image/jpeg', async request => {
    const n=++attempts;
    return { ...request, payload:'temporary-'+n, bytes:n===1?204801:n===2?170000:160000,
      mime:n===2?'image/png':request.mime,
      dispose:()=>disposed.push(n) };
  });
  assert.equal(image.payload,'temporary-3');
  assert.equal(image.bytes,160000);
  assert.deepEqual(disposed,[1,2]);
  const result=await uploadCompressedImage(async()=>image,async(payload,mime)=>{
    assert.equal(payload,'temporary-3'); assert.equal(mime,'image/jpeg');
    assert.deepEqual(disposed,[1,2]); return 'saved';
  });
  assert.equal(result,'saved'); assert.deepEqual(disposed,[1,2,3]);
});

test('over-budget and unexpected dimensions never upload original; temporary output cleaned if upload fails', async () => {
  let uploaded=0, cleanup=0, attempts=0;
  await assert.rejects(uploadCompressedImage(() => encodeWithinBudget('product',
    {width:1600,height:1100},'image/jpeg',async req => {
      attempts++; return {...req,payload:'candidate',bytes:300000,dispose:()=>cleanup++};
    }),async()=>{uploaded++;}),/لم تُرفع الصورة الأصلية/);
  assert.equal(uploaded,0); assert.equal(cleanup,attempts); assert.ok(attempts>1);
  await assert.rejects(uploadCompressedImage(()=>encodeWithinBudget('product',
    {width:600,height:400},'image/jpeg', async req => ({...req,width:req.width+1,payload:'bad',bytes:1000,dispose:()=>{}})),
  async()=>{uploaded++;}));
  assert.equal(uploaded,0);
  await assert.rejects(uploadCompressedImage(async()=>({payload:'prepared',mime:'image/jpeg',width:1,height:1,bytes:100,dispose:()=>cleanup++}),
    async()=>{throw new Error('network');}),/network/);
  assert.equal(cleanup,attempts+1);
});

test('both product and logo storage entrypoints on web/native route through compressor and new MIME', () => {
  for (const kind of ['product','logo']) {
    for (const native of [false,true]) {
      const file = kind==='product'?'../src/products/productImages':'../src/company/logoImage';
      const source=readFileSync(new URL(file+(native?'.native':'')+'.ts',import.meta.url),'utf8');
      assert.match(source,new RegExp("uploadCompressedImage\\(\\(\\) => compressSelectedImage\\(asset, '"+kind+"'\\)"));
      assert.match(source,/contentType: mime/);
      assert.doesNotMatch(source,/asset\.file|asset\.uri|asset\.mimeType/);
    }
  }
});
