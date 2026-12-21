import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import {
  connectFirestoreEmulator, doc, getDoc, getFirestore, serverTimestamp, setDoc,
  terminate, Timestamp, updateDoc, writeBatch,
} from 'firebase/firestore';
import { ensureTrialCompany } from '../src/data/trialCompany';

test('trial onboarding creates one isolated company per user with a shared trusted deadline', async (t) => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  assert.ok(host && /^(127\.0\.0\.1|localhost):\d+$/.test(host), 'A local emulator is required');
  const projectId = 'demo-vit-erp';
  const response = await fetch(`http://${host}/v1/projects/${projectId}/databases/(default)/documents/systemConfig/trialWindow`, {
    method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { startedAt: { timestampValue: '2020-01-01T00:00:00.123456Z' } } }),
  });
  assert.equal(response.ok, true);

  const apps = ['trial-first', 'trial-second', 'trial-forgery'].map((uid) => {
    const app = initializeApp({ projectId, apiKey: 'emulator-only' }, uid);
    const db = getFirestore(app);
    const [hostname, port] = host.split(':');
    connectFirestoreEmulator(db, hostname, Number(port), { mockUserToken: { sub: uid } });
    return { uid, app, db };
  });
  t.after(async () => {
    for (const { app, db } of apps) { await terminate(db); await deleteApp(app); }
  });
  const [first, second, attacker] = apps;
  const results = await Promise.all([
    ensureTrialCompany(first.db, first.uid),
    ensureTrialCompany(first.db, first.uid),
    ensureTrialCompany(second.db, second.uid),
  ]);
  assert.equal(results[0].companyId, results[1].companyId);
  assert.notEqual(results[0].companyId, results[2].companyId);
  for (const result of results) assert.equal(result.trialEndsAt.toISOString(), '2020-01-31T00:00:00.123Z');
  const firstCompany = doc(first.db, 'companies', results[0].companyId);
  assert.equal((await getDoc(firstCompany)).data()?.ownerId, first.uid);
  await assert.rejects(getDoc(doc(second.db, 'companies', results[0].companyId)),
    (error: { code?: string }) => error.code === 'permission-denied');
  await assert.rejects(updateDoc(firstCompany, { trialEndsAt: Timestamp.fromDate(new Date('2099-01-01')) }),
    (error: { code?: string }) => error.code === 'permission-denied');
  await assert.rejects(setDoc(doc(first.db, 'systemConfig', 'trialWindow'), { startedAt: serverTimestamp() }),
    (error: { code?: string }) => error.code === 'permission-denied');
  const otherCompany = `trial_${second.uid}`;
  const batch = writeBatch(first.db);
  batch.set(doc(first.db, 'companies', otherCompany, 'members', first.uid), {
    displayName: 'صاحب الشركة', role: 'owner', status: 'active',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  await assert.rejects(batch.commit(), (error: { code?: string }) => error.code === 'permission-denied');
  const forgedCompany = doc(attacker.db, 'companies', `trial_${attacker.uid}`);
  const forgedMember = doc(attacker.db, 'companies', `trial_${attacker.uid}`, 'members', attacker.uid);
  const validStart = new Timestamp(1577836800, 123456000);
  const data = {
    name: 'شركة تجريبية', country: 'IQ', currency: 'IQD', ownerId: attacker.uid,
    licenseLimit: 1, licensesUsed: 1, status: 'active', trialStartedAt: validStart,
    trialEndsAt: Timestamp.fromDate(new Date('2099-01-01')), createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  };
  await assert.rejects(setDoc(forgedCompany, data), (error: { code?: string }) => error.code === 'permission-denied');
  const forged = writeBatch(attacker.db);
  forged.set(forgedCompany, data);
  forged.set(forgedMember, {
    displayName: 'صاحب الشركة', role: 'owner', status: 'active',
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  });
  await assert.rejects(forged.commit(), (error: { code?: string }) => error.code === 'permission-denied');
});
