const test = require('node:test');
const assert = require('node:assert/strict');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const projectId = 'demo-vit-finance';
const emulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST && process.env.FIREBASE_AUTH_EMULATOR_HOST);
if (process.env.VIT_REQUIRE_LEDGER_EMULATOR === '1' && !emulator) throw new Error('Ledger test requires both emulators; no production fallback');

// Only synthetic emulator documents. All client access is read-only. This
// checks the real Firestore cursor/index and security-rule compatibility;
// the actual repository/component is independently exercised in the mobile fixture.
test('read-only ledger queries: precise date boundary/tied cursor, undated all-mode and tenant/tender access', { skip: !emulator }, async () => {
  const admin = initializeApp({projectId},'test-readonly-ledgers');
  const db = getFirestore(admin);
  const firebase = require('firebase/app'), authSdk = require('firebase/auth'), fs = require('firebase/firestore');
  const clients=[];
  async function createClient(name) {
    const app=firebase.initializeApp({projectId,apiKey:'demo',appId:'demo'},`ledger-${name}`);
    const auth=authSdk.getAuth(app);
    authSdk.connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
    const uid=(await authSdk.createUserWithEmailAndPassword(auth,`${name}-ledger@example.test`,'testpass1234')).user.uid;
    const store=fs.getFirestore(app);
    const [host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');
    fs.connectFirestoreEmulator(store,host,Number(port));clients.push({app,store});return {uid,store};
  }
  try {
    const owner=await createClient('owner'),warehouse=await createClient('warehouse'),outsider=await createClient('outsider');
    const companyId='ledger_synthetic_a',otherCompanyId='ledger_synthetic_b';
    const shop=db.collection('companies').doc(companyId),otherShop=db.collection('companies').doc(otherCompanyId);
    const timestamp=new Date('2026-12-25T21:00:00.000Z'); // Baghdad Dec 26 midnight
    const exclusiveEnd=new Date('2026-12-26T21:00:00.000Z');
    const batch=db.batch();
    batch.set(shop,{name:'Synthetic ledger',status:'active'});batch.set(otherShop,{name:'Other synthetic company',status:'active'});
    batch.set(shop.collection('members').doc(owner.uid),{role:'owner',status:'active'});
    batch.set(shop.collection('members').doc(warehouse.uid),{role:'warehouse',status:'active',permissions:{inventory:true,dashboard:false,sales:false}});
    batch.set(otherShop.collection('members').doc(outsider.uid),{role:'owner',status:'active'});
    batch.set(shop.collection('financeControl').doc('config'),{mode:'server-v2',activatedAt:timestamp});
    for(let i=0;i<35;i++)batch.set(shop.collection('inventoryMovements').doc(`m-${String(i).padStart(3,'0')}`),{type:'adjustment',quantity:1,productId:'prod',warehouseId:'wh',createdBy:owner.uid,createdAt:timestamp});
    batch.set(shop.collection('inventoryMovements').doc('before'),{type:'adjustment',quantity:1,createdAt:new Date(timestamp.getTime()-1)});
    batch.set(shop.collection('inventoryMovements').doc('next-day'),{type:'adjustment',quantity:1,createdAt:exclusiveEnd});
    batch.set(shop.collection('inventoryMovements').doc('undated'),{type:'adjustment',quantity:1});
    batch.set(otherShop.collection('inventoryMovements').doc('private-other'),{type:'adjustment',quantity:1,createdAt:timestamp});
    batch.set(shop.collection('warehouseStock').doc('wh_prod'),{warehouseId:'wh',productId:'prod',quantity:17,updatedAt:timestamp});
    batch.set(shop.collection('payments').doc('one-payment'),{direction:'customer',financeVersion:2,saleId:'sale',invoiceNumber:'INV-TEST',createdAt:timestamp,createdBy:owner.uid,origin:'collection',requestId:'synthetic-payment-request',method:'cash',amount:1000});
    batch.set(shop.collection('refunds').doc('one-refund'),{direction:'refund',financeVersion:2,saleId:'sale',invoiceNumber:'INV-TEST',creditNoteId:'credit',creditNumber:'CRN-TEST',createdAt:timestamp,createdBy:owner.uid,requestId:'synthetic-refund-request',method:'transfer',amount:200});
    await batch.commit();
    const base=fs.collection(owner.store,'companies',companyId,'inventoryMovements');
    const range=[fs.where('createdAt','>=',fs.Timestamp.fromDate(timestamp)),fs.where('createdAt','<',fs.Timestamp.fromDate(exclusiveEnd)),fs.orderBy('createdAt','desc'),fs.orderBy(fs.documentId(),'desc')];
    const first=await fs.getDocsFromServer(fs.query(base,...range,fs.limit(31)));
    assert.equal(first.size,31);assert.equal(first.metadata.fromCache,false);assert.equal(first.metadata.hasPendingWrites,false);
    const visible=first.docs.slice(0,30),last=visible[visible.length-1];
    const second=await fs.getDocsFromServer(fs.query(base,...range,fs.startAfter(last.data().createdAt,last.id),fs.limit(31)));
    assert.equal(second.size,5);const ids=[...visible,...second.docs].map(d=>d.id);assert.equal(new Set(ids).size,35);
    assert.ok(ids.every(id=>id.startsWith('m-')));assert.ok(ids.includes('m-000')&&ids.includes('m-034'));
    const all=await fs.getDocsFromServer(fs.query(base,fs.orderBy(fs.documentId()),fs.limit(39)));assert.equal(all.size,38);assert.ok(all.docs.some(d=>d.id==='undated'));
    assert.equal((await fs.getDocFromServer(fs.doc(owner.store,'companies',companyId,'warehouseStock','wh_prod'))).data().quantity,17);
    assert.equal((await fs.getDocsFromServer(fs.query(fs.collection(warehouse.store,'companies',companyId,'inventoryMovements'),fs.orderBy(fs.documentId()),fs.limit(1)))).size,1);
    assert.equal((await fs.getDocsFromServer(fs.query(fs.collection(owner.store,'companies',companyId,'payments'),...range,fs.limit(31)))).size,1);
    assert.equal((await fs.getDocsFromServer(fs.query(fs.collection(owner.store,'companies',companyId,'refunds'),...range,fs.limit(31)))).size,1);
    for(const source of ['payments','refunds'])await assert.rejects(fs.getDocsFromServer(fs.query(fs.collection(warehouse.store,'companies',companyId,source),...range,fs.limit(31))),{code:'permission-denied'});
    for(const source of ['inventoryMovements','payments','refunds'])await assert.rejects(fs.getDocsFromServer(fs.query(fs.collection(outsider.store,'companies',companyId,source),fs.orderBy(fs.documentId()),fs.limit(1))),{code:'permission-denied'});
    await assert.rejects(fs.getDocsFromServer(fs.query(fs.collection(owner.store,'companies',otherCompanyId,'inventoryMovements'),fs.orderBy(fs.documentId()),fs.limit(1))),{code:'permission-denied'});
  } finally {for(const {app,store} of clients){await fs.terminate(store);await firebase.deleteApp(app);}await deleteApp(admin);}
});
