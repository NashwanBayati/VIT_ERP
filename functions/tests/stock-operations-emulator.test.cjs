const test=require('node:test');const assert=require('node:assert/strict');
const {initializeApp,deleteApp}=require('firebase-admin/app');const {getFirestore}=require('firebase-admin/firestore');
const {executeFinancialCommand}=require('../lib/financeCommands.js');const {readStockOperationSnapshot}=require('../lib/stockOperations.js');
const emulator=Boolean(process.env.FIRESTORE_EMULATOR_HOST&&process.env.FIREBASE_AUTH_EMULATOR_HOST);
if(process.env.VIT_REQUIRE_FINANCE_EMULATOR==='1'&&!emulator)throw new Error('Emulator required');
test('stock transfer aggregation, simultaneous contention, ABA stale count, immutable links, gating and tenant scope',{skip:!emulator},async()=>{
 const projectId='demo-vit-finance',app=initializeApp({projectId},'stock-operation-tests'),db=getFirestore(app);
 const firebase=require('firebase/app'),authSdk=require('firebase/auth'),fs=require('firebase/firestore');
 const client=firebase.initializeApp({projectId,apiKey:'demo',appId:'demo'},'stock-op-client'),auth=authSdk.getAuth(client);
 authSdk.connectAuthEmulator(auth,'http://'+process.env.FIREBASE_AUTH_EMULATOR_HOST,{disableWarnings:true});
 const owner=(await authSdk.createUserWithEmailAndPassword(auth,'stock-op-owner@example.test','testpass1234')).user.uid;
 const firestore=fs.getFirestore(client),[host,port]=process.env.FIRESTORE_EMULATOR_HOST.split(':');fs.connectFirestoreEmulator(firestore,host,Number(port));
 const companyId='stock-ops-shop',shop=db.collection('companies').doc(companyId),other=db.collection('companies').doc('stock-ops-other');
 const read=async(c,id)=>(await shop.collection(c).doc(id).get()).data();
 const run=(requestId,body,uid=owner)=>executeFinancialCommand(db,uid,{companyId,requestId,...body});
 const transfer=(quantity)=>({kind:'transferStock',fromWarehouseId:'a',toWarehouseId:'b',items:[{productId:'p',quantity}],reason:'تحويل تجريبي'});
 const observe=(warehouseId='a',productId='p',uid=owner)=>readStockOperationSnapshot(db,uid,{companyId,warehouseId,productId});
 const count=(o,countedQuantity)=>({kind:'countStock',warehouseId:o.warehouseId,productId:o.productId,expectedQuantity:o.quantity,expectedVersion:o.version,countedQuantity,reason:'جرد تجريبي'});
 try{
  await shop.set({name:'Stock test',status:'active'});await other.set({name:'Other shop',status:'active'});
  await shop.collection('members').doc(owner).set({role:'owner',status:'active'});await shop.collection('members').doc('warehouse-only').set({role:'warehouse',status:'active',permissions:{inventory:true}});
  for(const name of ['a','b','c'])await shop.collection('warehouses').doc(name).set({name,status:'active'});await shop.collection('warehouses').doc('inactive').set({name:'I',status:'inactive'});
  await shop.collection('products').doc('p').set({name:'P',status:'active',itemType:'product'});await shop.collection('products').doc('q').set({name:'Q',status:'active',itemType:'product'});await shop.collection('products').doc('service').set({name:'Service',status:'active',itemType:'service'});
  await shop.collection('warehouseStock').doc('a_p').set({warehouseId:'a',productId:'p',quantity:10});await shop.collection('warehouseStock').doc('a_q').set({warehouseId:'a',productId:'q',quantity:3});
  await assert.rejects(run('transfer-before-activation',transfer(1)));await assert.rejects(observe());
  await shop.collection('financeControl').doc('config').set({mode:'server-v2'});
  const o=await observe();assert.equal(o.quantity,10);assert.equal((await shop.collection('financeCommands').get()).size,0);assert.equal((await shop.collection('stockOperations').get()).size,0);
  await assert.rejects(observe('a','p','warehouse-only'),/صلاحية/);await assert.rejects(run('transfer-unauthorized-1',transfer(1),'warehouse-only'),/صلاحية/);
  await assert.rejects(executeFinancialCommand(db,owner,{companyId:'stock-ops-other',requestId:'cross-tenant-transfer-01',...transfer(1)}),/صلاحية/);
  await assert.rejects(run('transfer-same-warehouse',{...transfer(1),toWarehouseId:'a'}));await assert.rejects(run('transfer-inactive-warehouse',{...transfer(1),toWarehouseId:'inactive'}));await assert.rejects(run('transfer-service-item',{...transfer(1),items:[{productId:'service',quantity:1}]}));
  // Repeated rows aggregate before checking availability: neither line may partially post.
  await assert.rejects(run('transfer-aggregate-short',{...transfer(6),items:[{productId:'p',quantity:6},{productId:'p',quantity:5}]}));
  await assert.rejects(run('transfer-multi-atomic',{...transfer(2),items:[{productId:'p',quantity:2},{productId:'q',quantity:4}]}));
  assert.equal((await read('warehouseStock','a_p')).quantity,10);assert.equal((await shop.collection('inventoryMovements').get()).size,0);
  const transferResult=await run('transfer-multi-succeed-01',{...transfer(1),items:[{productId:'p',quantity:1},{productId:'q',quantity:2},{productId:'p',quantity:1}]});
  assert.equal(transferResult.items.length,2);assert.equal(transferResult.items[0].quantity,2);
  assert.deepEqual(await run('transfer-multi-succeed-01',{...transfer(2),items:[{productId:'q',quantity:2},{productId:'p',quantity:2}]}),transferResult);
  await assert.rejects(run('transfer-multi-succeed-01',transfer(1)),/رقم الطلب/);
  assert.equal((await read('warehouseStock','a_p')).quantity,8);assert.equal((await read('warehouseStock','b_p')).quantity,2);assert.equal((await read('warehouseStock','a_q')).quantity,1);assert.equal((await read('warehouseStock','b_q')).quantity,2);
  const movements=await shop.collection('inventoryMovements').where('referenceId','==',transferResult.operationId).get();assert.equal(movements.size,4);assert.equal(movements.docs.reduce((sum,d)=>sum+d.data().quantity,0),0);assert.ok(movements.docs.every(d=>d.data().referenceType==='transfer'&&d.data().afterQuantity-d.data().beforeQuantity===d.data().quantity));
  assert.equal((await read('stockOperations',transferResult.operationId)).type,'transfer');
  // ABA: move quantity back to prior count, but its version is newer.
  const aba=await observe();await run('transfer-aba-out-00001',transfer(1));await run('transfer-aba-back-0001',{...transfer(1),fromWarehouseId:'b',toWarehouseId:'a'});assert.equal((await observe()).quantity,aba.quantity);
  await assert.rejects(run('count-aba-stale-command',count(aba,9)),/تغير رصيد/);
  const concurrent=await Promise.allSettled([run('transfer-concurrent-001',transfer(6)),run('transfer-concurrent-002',transfer(6))]);assert.equal(concurrent.filter(x=>x.status==='fulfilled').length,1);assert.equal((await read('warehouseStock','a_p')).quantity,2);
  const current=await observe();const counted=await run('count-negative-delta-001',count(current,0));assert.equal(counted.delta,-2);assert.equal((await read('warehouseStock','a_p')).quantity,0);assert.deepEqual(await run('count-negative-delta-001',count(current,0)),counted);
  const countMovement=await shop.collection('inventoryMovements').where('referenceId','==',counted.operationId).get();assert.equal(countMovement.size,1);assert.equal(countMovement.docs[0].data().type,'count_adjustment');assert.equal(countMovement.docs[0].data().quantity,-2);
  const zeroObs=await observe();const zero=await run('count-zero-noop-00001',count(zeroObs,0));assert.equal(zero.delta,0);assert.equal((await shop.collection('inventoryMovements').where('referenceId','==',zero.operationId).get()).size,0);assert.equal((await observe()).version,zeroObs.version);
  const missing=await observe('c','q');assert.equal(missing.version,'missing');await run('count-positive-delta-01',count(missing,4));assert.equal((await read('warehouseStock','c_q')).quantity,4);
  assert.equal((await shop.collection('payments').get()).size,0);assert.equal((await shop.collection('sales').get()).size,0);assert.equal((await shop.collection('refunds').get()).size,0);
  const op=fs.doc(firestore,'companies',companyId,'stockOperations',counted.operationId);assert.equal((await fs.getDocFromServer(op)).data().delta,-2);await assert.rejects(fs.updateDoc(op,{delta:3}));await assert.rejects(fs.setDoc(fs.doc(firestore,'companies',companyId,'stockOperations','fake'),{type:'count'}));await assert.rejects(fs.getDocsFromServer(fs.collection(firestore,'companies','stock-ops-other','stockOperations')));
  await assert.rejects(fs.updateDoc(fs.doc(firestore,'companies',companyId,'warehouseStock','a_p'),{quantity:100}));
 }finally{await fs.terminate(firestore);await firebase.deleteApp(client);await db.terminate();await deleteApp(app);}
});
