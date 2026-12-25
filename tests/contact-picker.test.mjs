import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  candidateFrom, cleanPhone, samePhone, phoneComparisonKey, matchesPhoneQuery, isPhoneOnlyName,
  initialPhoneChoice, contactValues, fillContactForm, overwritesContact, parseSingleVCard,
  supportedWebPicker, selectBrowserContact, selectNativeContact, contactRecordMatches, resolveExactCustomer,
  CONTACT_FILE_MAX_BYTES,
} from '../src/contacts/contactModel.ts';

test('web picker is available only in a secure top-level context with the actual select API', () => {
  const picker = { select: async () => [] };
  assert.equal(supportedWebPicker(true, true, picker), true);
  assert.equal(supportedWebPicker(false, true, picker), false);
  assert.equal(supportedWebPicker(true, false, picker), false);
  assert.equal(supportedWebPicker(true, true, undefined), false);
  assert.equal(supportedWebPicker(true, true, {}), false);
});

test('direct browser gesture requests one contact and only name/tel; no other fields', async () => {
  let invoked = false;
  const picker = { select: (fields, options) => {
    invoked = true;
    assert.deepEqual(fields, ['name','tel']);
    assert.deepEqual(options, { multiple: false });
    return Promise.resolve([{ name: ['أحمد'], tel: ['٠٧٧٠١٢٣٤٥٦٧', '+49 170 1234567'], email: ['private@example.test'] }]);
  } };
  const pending = selectBrowserContact(picker);
  assert.equal(invoked, true); // no async preflight consumes user activation
  const result = await pending;
  assert.equal(result.kind, 'selected');
  assert.deepEqual(result.contact, { name: 'أحمد', phones: [{ number: '07701234567' },{ number: '+49 170 1234567' }] });
  assert.equal('email' in result.contact, false);
});

test('cancel, denial, malformed or bulk results never yield fields to apply', async () => {
  assert.deepEqual(await selectBrowserContact({ select: async () => [] }), { kind: 'cancelled' });
  assert.deepEqual(await selectBrowserContact({ select: async () => { throw { name: 'AbortError' }; } }), { kind: 'cancelled' });
  assert.deepEqual(await selectBrowserContact({ select: async () => { throw { name: 'NotAllowedError' }; } }), { kind: 'denied' });
  assert.deepEqual(await selectBrowserContact({ select: async () => [{},{}] }), { kind: 'invalid' });
  assert.deepEqual(await selectBrowserContact({ select: async () => [{email:['never-read']}] }), { kind: 'invalid' });
});

test('native adapter uses only one chosen ID, checks permission only after a selected read fails', async () => {
  const calls = [];
  const selected = { id: 'opaque-selected-id' };
  const result = await selectNativeContact({
    pick: async () => { calls.push('pick'); return selected; },
    readSelected: async record => { calls.push('read-selected'); assert.equal(record, selected); return { name: 'عامل', phones: [{ number: '07701234567' }] }; },
    permissions: async () => { calls.push('permissions'); return null; },
  });
  assert.equal(result.kind, 'selected');
  assert.deepEqual(calls, ['pick','read-selected']);
  calls.length = 0;
  assert.deepEqual(await selectNativeContact({
    pick: async () => { calls.push('pick'); return null; },
    readSelected: async () => { calls.push('read-selected'); throw Error(); },
    permissions: async () => { calls.push('permissions'); return null; },
  }), { kind: 'cancelled' });
  assert.deepEqual(calls, ['pick']);
  assert.deepEqual(await selectNativeContact({
    pick: async () => selected,
    readSelected: async () => { throw Error('permission'); },
    permissions: async () => ({ granted: false, canAskAgain: true }),
  }), { kind: 'permission-required' });
  assert.deepEqual(await selectNativeContact({
    pick: async () => selected, readSelected: async () => { throw Error(); },
    permissions: async () => ({ granted:false, canAskAgain:false }),
  }), { kind:'denied' });
});

test('multiple distinct phone numbers require an explicit choice; name-only never erases a phone', () => {
  const candidate = candidateFrom('سارة', ['07701234567', '+9647701234567', '+49 170 1234567']);
  assert.equal(candidate.phones.length, 2);
  assert.equal(initialPhoneChoice(candidate), undefined);
  assert.equal(contactValues(candidate, undefined), null);
  assert.equal(contactValues(candidate, 'not-provided'), null);
  assert.deepEqual(contactValues(candidate, candidate.phones[1].number), { name: 'سارة', phone: '+49 170 1234567' });
  assert.deepEqual(fillContactForm({ name:'قديم', phoneNumber:'12345', notes:'preserve' }, contactValues(candidate, null)),
    { name:'سارة', phoneNumber:'12345', notes:'preserve' });
  assert.equal(overwritesContact({name:'قديم',phone:'12345'}, contactValues(candidate, null)), true);
  assert.equal(overwritesContact({name:'سارة',phone:'07701234567'}, {phone:'+9647701234567'}), false);
});

test('phone entry keeps international prefixes, supports Arabic digits and exact Iraqi local/intl matching', () => {
  assert.equal(cleanPhone(' +٤٩ (١٧٠) ١٢٣٤٥٦٧ '), '+49 (170) 1234567');
  assert.equal(phoneComparisonKey('0770 123 4567'), '9647701234567');
  assert.ok(samePhone('٠٧٧٠١٢٣٤٥٦٧','009647701234567'));
  assert.ok(samePhone('+49 170 1234567','00491701234567'));
  assert.ok(matchesPhoneQuery('07701234567','770123'));
  assert.equal(samePhone('07701234567','07801234567'), false);
  assert.equal(isPhoneOnlyName('٠٧٧٠١٢٣٤٥٦٧'), true);
  assert.equal(isPhoneOnlyName('متجر 123'), false);
});

test('single vCard fallback imports only name/tel, rejects multiple contacts, overlarge or encoded files', () => {
  const one = 'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:نور الرافدين\r\nTEL;TYPE=CELL:+9647701234567\r\nTEL;TYPE=WORK:+49 170 1234567\r\nEMAIL:private@example.test\r\nADR:secret\r\nEND:VCARD';
  const parsed = parseSingleVCard(one);
  assert.equal(parsed.name, 'نور الرافدين');
  assert.equal(parsed.phones.length, 2);
  assert.ok(!JSON.stringify(parsed).includes('secret'));
  assert.ok(!JSON.stringify(parsed).includes('private@example'));
  assert.equal(parseSingleVCard(one + '\n' + one), null);
  assert.equal(parseSingleVCard('x'.repeat(CONTACT_FILE_MAX_BYTES + 1)), null);
  assert.equal(parseSingleVCard('BEGIN:VCARD\nFN;ENCODING=QUOTED-PRINTABLE:=AB\nEND:VCARD'), null);
  assert.equal(parseSingleVCard('BEGIN:VCARD\nN:الاسم;نور;;\nEND:VCARD').name, 'نور الاسم');
});

test('company matching never coerces same-number different-name or ambiguous duplicates into a customer ID', () => {
  const a = { id:'a', values:{ name:'أحمد', phoneNumber:'07701234567', status:'active' } };
  const b = { id:'b', values:{ name:'علي', phoneNumber:'+9647701234567', status:'active' } };
  assert.ok(contactRecordMatches(a,{phone:'009647701234567',exact:true}));
  assert.ok(contactRecordMatches(a,{phone:'770123'}));
  assert.deepEqual(resolveExactCustomer([a], 'أحمد', '+9647701234567'), {kind:'existing', record:a});
  assert.deepEqual(resolveExactCustomer([a], 'علي', '07701234567'), {kind:'ambiguous'});
  assert.deepEqual(resolveExactCustomer([a,b], 'أحمد', '07701234567'), {kind:'ambiguous'});
  assert.deepEqual(resolveExactCustomer([{...a,values:{...a.values,status:'inactive'}}], 'أحمد','07701234567'), {kind:'ambiguous'});
  assert.deepEqual(resolveExactCustomer([], 'أحمد','07701234567'), {kind:'new'});
});

test('native Expo config pins a compatible contacts module and blocks write permission', () => {
  const app = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies['expo-contacts'], '~58.0.11');
  assert.match(lock.packages['node_modules/expo-contacts'].version, /^58\.0\./);
  assert.ok(app.expo.android.blockedPermissions.includes('android.permission.WRITE_CONTACTS'));
  assert.ok(app.expo.plugins.some(plugin => Array.isArray(plugin) && plugin[0] === 'expo-contacts'));
});
