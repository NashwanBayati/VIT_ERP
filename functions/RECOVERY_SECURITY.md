# WhatsApp recovery hardening

The server keeps the existing callable names and provider configuration. This
change does **not** configure or deploy Firebase, WhatsApp, or App Check.

## Behavior

- The normalized Iraqi mobile number and account UID each have a server-side
  budget: one request per minute, at most five requests and five failed OTP
  guesses per one-hour window. Reissuing a code or changing the recovery number
  cannot reset the account budget. Each individual six-digit challenge also has
  a five-guess limit and a ten-minute lifetime.
- Verification, failure counting and one-time consumption are one Firestore
  transaction. A successful code is consumed before generating the Firebase
  reset link; the user must request another code if link generation fails.
- Unknown, ambiguous, rate-limited and provider-failed requests all receive the
  same configured response. This prevents **response-content** enumeration.
  Delivery/DB timing still varies, so do not treat this as complete timing-side
  channel protection. The login screen says the code may arrive rather than
  promising it was definitely delivered.
- State remains in the existing server-only `passwordRecoveryCodes` collection.
  Document IDs and OTP digests use domain-separated HMAC-SHA256 with the
  existing server-only provider token. No OTP plaintext is stored in Firestore.
  Rotating the provider token intentionally invalidates in-flight challenges
  and state identifiers; previously issued legacy codes are also invalid.
- Contact resolution fails closed if multiple different accounts share a
  number, if a contact's owner/admin membership is inactive, or if the Auth
  account is absent, disabled, or lacks an email. The mapping is checked
  again after OTP consumption. Resolve duplicate contacts without exposing
  account details publicly.
- Callable company member creation additionally checks active owner/admin
  membership up front and again in the mutation transaction.

## Before enabling public recovery

1. Configure a WhatsApp Business authentication template, a trusted HTTPS
   provider endpoint and a server-only `WHATSAPP_PROVIDER_TOKEN`. Store the
   secret securely; do not put it in mobile/web EXPO_PUBLIC variables. The
   provider must accept the existing POST body and Bearer credential. The
   server rejects insecure URLs, denies redirects, and times out deliveries.
2. Keep the existing Firestore denial of direct client reads/writes to
   `passwordRecoveryCodes`. Enable a Firestore TTL policy on its
   `expiresAt` field so unverified/unknown-number rate records do not accumulate.
   Check the existing collection-group index for active members' recovery
   phone query in an emulator/staging project.
3. **Prove ownership of recovery numbers during enrollment/change**; the
   current app records numbers but does not individually verify possession
   at enrollment. Do not rely on an unverified profile or invitation phone
   in production. Review phone reassignment, duplicate contacts, admin
   changes to worker contacts, and a recovery option for ID-only owners.
   This PR is compatible with current records but is not proof of contact
   ownership. Keep public recovery disabled until these flows are ready.
4. Configure Firebase App Check in the web and native clients, then enforce
   it for the callable endpoints. Add provider/gateway or application-level
   distributed abuse controls (phone/account budgets cannot stop many
   distinct fake phones). App Check is deliberately not newly enforced here
   because the existing clients are not configured to send its token.
5. Exercise the request and verify endpoints, reset-link completion, duplicate
   contacts, disabled accounts, cooldown, concurrency and provider failure in
   an isolated Firebase Emulator/staging project with a fake provider. Test
   both Arabic web and native login screens before deploying or enabling the
   real provider. Do not test by sending unsolicited real WhatsApp messages.

## Local tests

`npm ci --prefix functions` and `npm test --prefix functions` build and run
the policy and mocked callable regression tests. No provider or Firebase
credentials are necessary. The mock serializes Firestore transactions; real
Firestore retry/concurrency behavior still needs emulator/staging validation.
