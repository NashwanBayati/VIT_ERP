import test from 'node:test';
import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase/app';
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, orderBy, query, serverTimestamp, setDoc, terminate } from 'firebase/firestore';
import { createSalesRepository } from '../src/sales/repository';

test('seller deficit posts atomically, is auditable, can be replenished/returned, and stays company scoped', async t => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), 'A local emulator is required');
  const projectId = 'demo-vit-erp';
  const cname = 'deficit-test';
  const [hostname, port] = host.split(':');
  function client(uid: string) {
    const app = initializeApp({projectId, apiKey:'emulator-only'}, 'deficit-'+uid);
    const db = getFirestore(app);
    connectFirestoreEmulator(db, hostname, Number(port), {mockUserToken:{sub:uid}});
    t.after(async()=>{ await terminate(db); await deleteApp(app); });
    return db;
  }
  async function seed(path:string, fields:Record<string,object>) {
    const response = await fetch(`http://${host}/v1/projects/${projectId}/databases/(default)/documents/${path}`, {
      method:'PATCH', headers:{Authorization:'Bearer owner','Content-Type':'application/json'}, body:JSON.stringify({fields})
    });
    assert.equal(response.ok,true);
  }
  const base = 'companies/'+cname;
  await seed(base, {status:{stringValue:'active'}});
  for (const [uid,role] of [['seller','sales'],['warehouse','warehouse'],['manager','admin']]) {
    await seed(base+'/members/'+uid,{status:{stringValue:'active'},role:{stringValue:role}});
  }
  await seed(base+'/warehouses/w1',{status:{stringValue:'active'},name:{stringValue:'Main'}});
  for (const id of ['p1','p2','p3']) {
    await seed(base+'/products/'+id,{status:{stringValue:'active'},name:{stringValue:id},itemType:{stringValue:'product'},unit:{stringValue:'piece'},salePrice:{integerValue:'1000'},minimumStock:{integerValue:'2'},purchasePrice:{integerValue:'700'}});
  }
  await seed(base+'/warehouseStock/w1_p1',{warehouseId:{stringValue:'w1'},productId:{stringValue:'p1'},quantity:{integerValue:'1'}});
  const seller = client('seller'), manager = client('manager'), wh = client('warehouse'), outsider=client('outsider');
  const ref = (db:ReturnType<typeof getFirestore>, productId='p1')=>doc(db,base,'warehouseStock','w1_'+productId);
  const repo=createSalesRepository(seller);
  const invoice = await repo.postSale(cname,'seller',{warehouseId:'w1',items:[{productId:'p1',quantity:3},{productId:'p2',quantity:2},{productId:'p3',quantity:1}],discount:0,paidAmount:6000});
  assert.equal(invoice.status,'posted');
  assert.equal(invoice.total,6000);
  assert.deepEqual(invoice.lowStockWarnings?.map(a=>a.remaining),[-2,-2,-1]);
  const saved=(await getDoc(doc(manager,base,'sales',invoice.id))).data()!;
  assert.equal(typeof saved.stockDeficitAt.toMillis, 'function');
  assert.equal((await getDocs(query(collection(manager,base,'sales'),orderBy('stockDeficitAt','desc')))).docs[0].id,invoice.id);
  assert.deepEqual(saved.items.map((row:{stockBefore:number;stockAfter:number})=>[row.stockBefore,row.stockAfter]),[[1,-2],[0,-2],[0,-1]]);
  assert.equal((await getDoc(ref(manager))).data()?.quantity,-2);
  assert.equal((await getDoc(ref(manager,'p2'))).data()?.quantity,-2);
  const stockData={warehouseId:'w1',productId:'p1',quantity:-99,updatedAt:serverTimestamp()};
  await assert.rejects(setDoc(ref(seller), stockData), /permission/i);
  await assert.rejects(setDoc(ref(seller), {...stockData,lastSaleId:invoice.id,saleLineIndex:0}), /permission/i);
  await assert.rejects(setDoc(ref(outsider), {...stockData,quantity:0}), /permission/i);
  await assert.rejects(createSalesRepository(wh).postSale(cname,'warehouse',{warehouseId:'w1',items:[{productId:'p1',quantity:1}],discount:0,paidAmount:1000}));
  assert.equal(await createSalesRepository(wh).addStock(cname,'warehouse',{warehouseId:'w1',productId:'p1',quantity:1}),-1);
  // Return recovers original quantities plus replenishment; no duplicate deletion.
  await repo.returnSale(cname,'seller',invoice.id);
  assert.equal((await getDoc(ref(manager))).data()?.quantity,2);
  assert.equal((await getDoc(ref(manager,'p2'))).data()?.quantity,0);
  assert.equal((await getDoc(doc(manager,base,'sales',invoice.id))).data()?.status,'returned');
});
