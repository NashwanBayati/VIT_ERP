import { createHmac, timingSafeEqual } from 'node:crypto';

// All windows use trusted server time, never timestamps supplied by the caller.
// A new code must not reset either the phone's or the account's guessing budget.
export const recoveryPolicy = {
  windowMs: 60 * 60 * 1000,
  cooldownMs: 60 * 1000,
  maxRequests: 5,
  maxFailedAttempts: 5,
  codeLifetimeMs: 10 * 60 * 1000,
  stateRetentionMs: 2 * 60 * 60 * 1000,
} as const;

export type RecoveryBudget = {
  windowStartedAtMs: number;
  lastRequestAtMs: number;
  requests: number;
  failedAttempts: number;
};

export type RecoveryChallenge = {
  id: string;
  uid: string;
  digest: string;
  expiresAtMs: number;
  failedAttempts: number;
};

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function readBudget(value: unknown, now: number): RecoveryBudget {
  if (value && typeof value === 'object') {
    const budget = value as Partial<RecoveryBudget>;
    if (isCounter(budget.windowStartedAtMs) && isCounter(budget.lastRequestAtMs)
      && isCounter(budget.requests) && isCounter(budget.failedAttempts)
      && budget.windowStartedAtMs <= now) {
      // Reset the one-hour budget, not the most recent request's cooldown.
      const inWindow = now - budget.windowStartedAtMs < recoveryPolicy.windowMs;
      return {
        windowStartedAtMs: inWindow ? budget.windowStartedAtMs : now,
        lastRequestAtMs: budget.lastRequestAtMs,
        requests: inWindow ? budget.requests : 0,
        failedAttempts: inWindow ? budget.failedAttempts : 0,
      };
    }
  }
  return { windowStartedAtMs: now, lastRequestAtMs: 0, requests: 0, failedAttempts: 0 };
}

export function reserveRecoveryRequest(value: unknown, now: number): RecoveryBudget | null {
  const budget = readBudget(value, now);
  if (budget.requests >= recoveryPolicy.maxRequests
    || budget.failedAttempts >= recoveryPolicy.maxFailedAttempts
    || (budget.lastRequestAtMs > 0 && now - budget.lastRequestAtMs < recoveryPolicy.cooldownMs)) {
    return null;
  }
  return { ...budget, lastRequestAtMs: now, requests: budget.requests + 1 };
}

export function recoveryCanVerify(value: unknown, now: number): boolean {
  return readBudget(value, now).failedAttempts < recoveryPolicy.maxFailedAttempts;
}

export function recordRecoveryFailure(value: unknown, now: number): RecoveryBudget {
  const budget = readBudget(value, now);
  return { ...budget, failedAttempts: Math.min(budget.failedAttempts + 1, recoveryPolicy.maxFailedAttempts) };
}

export function normalizeWhatsAppNumber(raw: unknown): string {
  let digits = typeof raw === 'string' && raw.length <= 64
    ? raw.replace(/[^0-9]/g, '') : '';
  if (digits.startsWith('00964')) digits = digits.slice(2);
  if (digits.startsWith('0')) digits = `964${digits.slice(1)}`;
  return /^9647[0-9]{9}$/.test(digits) ? digits : '';
}

export function isRecoveryCode(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{6}$/.test(value);
}

// Use the existing secret provider token as a key so a copied challenge
// digest cannot be brute-forced offline from the one-million possible codes.
// Domain-separated HMAC identifiers also avoid raw phone numbers in doc IDs.
function keyedHash(secret: string, value: string): string {
  return createHmac('sha256', secret).update(value).digest('hex');
}

export function recoveryStateId(secret: string, scope: 'phone' | 'account', identity: string): string {
  return `${scope}_${keyedHash(secret, JSON.stringify(['vit.recovery.state.v1', scope, identity]))}`;
}

export function recoveryCodeDigest(secret: string, phone: string, challengeId: string, code: string): string {
  return keyedHash(secret, JSON.stringify(['vit.recovery.code.v1', phone, challengeId, code]));
}

export function recoveryChallengeMatches(
  challenge: RecoveryChallenge,
  secret: string,
  phone: string,
  code: string,
): boolean {
  if (!/^[0-9a-f]{64}$/.test(challenge.digest)) return false;
  const expected = recoveryCodeDigest(secret, phone, challenge.id, code);
  return timingSafeEqual(Buffer.from(challenge.digest, 'hex'), Buffer.from(expected, 'hex'));
}

export function readRecoveryChallenge(value: unknown, now: number): RecoveryChallenge | null {
  if (!value || typeof value !== 'object') return null;
  const challenge = value as Partial<RecoveryChallenge>;
  if (typeof challenge.id !== 'string' || typeof challenge.uid !== 'string'
    || typeof challenge.digest !== 'string' || !isCounter(challenge.expiresAtMs)
    || !isCounter(challenge.failedAttempts) || challenge.failedAttempts >= recoveryPolicy.maxFailedAttempts
    || challenge.expiresAtMs <= now) {
    return null;
  }
  return {
    id: challenge.id, uid: challenge.uid, digest: challenge.digest,
    expiresAtMs: challenge.expiresAtMs, failedAttempts: challenge.failedAttempts,
  };
}

export function isActiveCompanyAdmin(member: unknown): boolean {
  if (!member || typeof member !== 'object') return false;
  const data = member as { status?: unknown; role?: unknown };
  return data.status === 'active' && (data.role === 'owner' || data.role === 'admin');
}
