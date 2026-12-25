const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isActiveCompanyAdmin, isRecoveryCode, normalizeWhatsAppNumber,
  readRecoveryChallenge, recordRecoveryFailure, recoveryCanVerify,
  recoveryChallengeMatches, recoveryCodeDigest, recoveryPolicy,
  recoveryStateId, reserveRecoveryRequest,
} = require('../lib/recoveryPolicy.js');

const now = 1_800_000_000_000;
const phone = '9647701234567';
const secret = 'test-secret-not-a-provider-token';

test('normalizes Iraqi mobile formats to a common rate-limit identity', () => {
  for (const raw of ['07701234567', '+964 770 123 4567', '009647701234567']) {
    assert.equal(normalizeWhatsAppNumber(raw), phone);
  }
  assert.equal(normalizeWhatsAppNumber('123'), '');
  assert.equal(normalizeWhatsAppNumber('0'.repeat(65)), '');
  assert.equal(normalizeWhatsAppNumber(null), '');
});

test('enforces a one-minute cooldown and max five sends per hour', () => {
  let budget = reserveRecoveryRequest(undefined, now);
  assert.ok(budget);
  assert.equal(reserveRecoveryRequest(budget, now + 59_999), null);
  for (let i = 1; i < recoveryPolicy.maxRequests; i++) {
    budget = reserveRecoveryRequest(budget, now + i * recoveryPolicy.cooldownMs);
    assert.ok(budget);
  }
  assert.equal(reserveRecoveryRequest(budget, now + 5 * recoveryPolicy.cooldownMs), null);
  assert.ok(reserveRecoveryRequest(budget, now + recoveryPolicy.windowMs));
});

test('cooldown survives crossing the fixed accounting window', () => {
  let budget = reserveRecoveryRequest(undefined, now);
  const recent = now + recoveryPolicy.windowMs - 20_000;
  budget = reserveRecoveryRequest(budget, recent);
  assert.ok(budget);
  assert.equal(reserveRecoveryRequest(budget, now + recoveryPolicy.windowMs), null);
  assert.ok(reserveRecoveryRequest(budget, recent + recoveryPolicy.cooldownMs));
});

test('reissuing a code does not reset failed attempts; lockout is shared by the budget', () => {
  let budget = reserveRecoveryRequest(undefined, now);
  budget = recordRecoveryFailure(budget, now + 2);
  budget = recordRecoveryFailure(budget, now + 4);
  budget = reserveRecoveryRequest(budget, now + recoveryPolicy.cooldownMs);
  assert.equal(budget.failedAttempts, 2);
  for (let i = 0; i < 3; i++) {
    budget = recordRecoveryFailure(budget, now + recoveryPolicy.cooldownMs + i + 1);
  }
  assert.equal(recoveryCanVerify(budget, now + 2 * recoveryPolicy.cooldownMs), false);
  assert.equal(reserveRecoveryRequest(budget, now + 2 * recoveryPolicy.cooldownMs), null);
  assert.equal(recoveryCanVerify(budget, now + recoveryPolicy.windowMs), true);
});

test('challenge digest binds secret, phone, and nonce and is constant-size', () => {
  const challenge = {
    id: 'random-challenge-id', uid: 'member',
    digest: recoveryCodeDigest(secret, phone, 'random-challenge-id', '123456'),
    expiresAtMs: now + recoveryPolicy.codeLifetimeMs,
    failedAttempts: 0,
  };
  assert.equal(challenge.digest.length, 64);
  assert.equal(recoveryChallengeMatches(challenge, secret, phone, '123456'), true);
  assert.equal(recoveryChallengeMatches(challenge, secret, phone, '123457'), false);
  assert.equal(recoveryChallengeMatches(challenge, secret, '9647701234568', '123456'), false);
  assert.equal(recoveryChallengeMatches(challenge, 'other-secret', phone, '123456'), false);
  assert.equal(recoveryChallengeMatches({ ...challenge, id: 'reissued' }, secret, phone, '123456'), false);
  assert.equal(recoveryChallengeMatches({ ...challenge, digest: 'broken' }, secret, phone, '123456'), false);
});

test('rejects expired, consumed, and exhausted challenges', () => {
  const challenge = {
    id: 'challenge', uid: 'member', digest: 'a'.repeat(64),
    expiresAtMs: now + recoveryPolicy.codeLifetimeMs, failedAttempts: 0,
  };
  assert.deepEqual(readRecoveryChallenge(challenge, now), challenge);
  assert.equal(readRecoveryChallenge(challenge, challenge.expiresAtMs), null);
  assert.equal(readRecoveryChallenge(null, now), null);
  assert.equal(readRecoveryChallenge({ ...challenge, failedAttempts: recoveryPolicy.maxFailedAttempts }, now), null);
  assert.equal(readRecoveryChallenge({ ...challenge, failedAttempts: -1 }, now), null);
  assert.equal(isRecoveryCode('123456'), true);
  assert.equal(isRecoveryCode('1234567'), false);
  assert.equal(isRecoveryCode('12a456'), false);
});

test('state IDs are deterministic, scoped and do not contain raw phone or UID', () => {
  const phoneId = recoveryStateId(secret, 'phone', phone);
  const accountId = recoveryStateId(secret, 'account', phone);
  assert.equal(phoneId, recoveryStateId(secret, 'phone', phone));
  assert.notEqual(phoneId, accountId);
  assert.notEqual(phoneId, recoveryStateId('other-secret', 'phone', phone));
  assert.ok(/^phone_[0-9a-f]{64}$/.test(phoneId));
  assert.ok(!phoneId.includes(phone));
});

test('only active company owners and admins pass server member management', () => {
  assert.equal(isActiveCompanyAdmin({ role: 'owner', status: 'active' }), true);
  assert.equal(isActiveCompanyAdmin({ role: 'admin', status: 'active' }), true);
  assert.equal(isActiveCompanyAdmin({ role: 'admin', status: 'disabled' }), false);
  assert.equal(isActiveCompanyAdmin({ role: 'owner' }), false);
  assert.equal(isActiveCompanyAdmin({ role: 'sales', status: 'active' }), false);
  assert.equal(isActiveCompanyAdmin(undefined), false);
});
