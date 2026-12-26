// Run only after reviewing a dry-run and deploying the index-aware rules.
// Requires trusted Firebase Admin credentials; never stores credentials.
import { createHash } from 'node:crypto';
import { initializeApp, applicationDefault } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { barcodeKey } from '../../src/barcode/barcodeModel.ts';
const args = process.argv.slice(2);
const project = args.find(arg => arg.startsWith('--project='))?.slice(10);
const company = args.find(arg => arg.startsWith('--company='))?.slice(10);
const apply = args.includes('--apply');
const expected = args.find(arg => arg.startsWith('--expect='))?.slice(9);
if (!project || !company || company.includes('/') || !/^[a-z0-9-]+$/.test(project)) {
  throw new Error('Supply explicit --project=PROJECT --company=COMPANY [--apply]. Default is dry run.');
}
if (apply && (!args.includes('--reviewed') || !/^[a-f0-9]{64}$/.test(expected ?? ''))) throw new Error('Apply requires --reviewed and --expect=PLAN_DIGEST from the reviewed dry run.');
const app = initializeApp({ projectId: project, credential: applicationDefault() });
const db = getFirestore(app);
const base = db.collection('companies').doc(company);
const state = base.collection('barcodeSettings').doc('indexV1');
if (!(await base.get()).exists) throw new Error('Company does not exist');
if ((await state.get()).data()?.ready === true) throw new Error('Index already ready; no automatic rewrite. Review conflict claims manually.');
// Freeze old clients only in the explicitly approved apply phase. This
// is a trusted admin marker; failures intentionally leave the freeze in
// place for review/resumption rather than enabling a race during backfill.
if (apply) await db.runTransaction(async tx => {
  const phase = await tx.get(state);
  if (phase.data()?.ready === true) throw new Error('Already ready');
  tx.set(state, { ready: false, migrating: true });
});
const products = await base.collection('products').get();
const groups = new Map();
const invalid = [];
for (const item of products.docs) {
  const raw = item.data().barcode ?? '';
  try {
    if (typeof raw !== 'string') throw new Error('Barcode is not text');
    const key = barcodeKey(raw);
    if (!key) continue;
    const rows = groups.get(key) ?? [];
    rows.push({ id: item.id, raw }); groups.set(key, rows);
  } catch { invalid.push(item.id); }
}
const conflicts = [...groups].filter(([, rows]) => rows.length > 1);
const planDigest = createHash('sha256').update(JSON.stringify({
  groups: [...groups].sort(([a],[b]) => a.localeCompare(b)).map(([key, rows]) =>
    [key, [...rows].sort((a,b) => a.id.localeCompare(b.id))]),
  invalid: invalid.sort(),
})).digest('hex');
console.log(JSON.stringify({ project, company, products: products.size, unique: groups.size - conflicts.length,
  conflicts: conflicts.map(([key, rows]) => ({ key, productIds: rows.map(r => r.id) })), invalid, planDigest, apply }, null, 2));
if (!apply) process.exit(0);
if (expected !== planDigest) throw new Error('Barcode plan changed after review. Freeze stays active; rerun dry run and review the new digest.');
if (invalid.length) throw new Error('Repair malformed codes with trusted reviewed migration first. Freeze stays active; no index writes performed.');
const existing = await base.collection('barcodeIndex').get();
for (const doc of existing.docs) {
  const rows = groups.get(doc.id);
  if (!rows || (doc.data().status === 'claimed' && (rows.length !== 1 || rows[0].id !== doc.data().productId)))
    throw new Error('Existing index mismatch; review manually. Freeze stays active; no index writes performed.');
}
// Rules freeze all client barcode edits during the explicit migration phase. New empty-barcode
// products are harmless. Run in a maintenance window, with no Admin writers.
let batch = db.batch(), count = 0;
async function flush() { if (count) { await batch.commit(); batch = db.batch(); count = 0; } }
for (const [key, rows] of groups) {
  if (count + rows.length + 1 > 400) await flush();
  if (rows.length > 390) throw new Error('Unusually large conflict requires separate review.');
  const ref = base.collection('barcodeIndex').doc(key);
  if (rows.length === 1) {
    batch.set(ref, { status: 'claimed', productId: rows[0].id });
    batch.update(base.collection('products').doc(rows[0].id), { barcodeKey: key });
    count += 2;
  } else {
    batch.set(ref, { status: 'conflict', productIds: rows.map(r => r.id) });
    count++;
    for (const row of rows) {
      batch.update(base.collection('products').doc(row.id), { barcodeKey: FieldValue.delete() });
      count++;
    }
  }
}
await flush();
// Mark ready only after all claims and quarantined duplicates are committed.
await state.set({ ready: true, migrating: false });
console.log('Index ready. Conflicts are reserved and require manual review; no product records were deleted.');
