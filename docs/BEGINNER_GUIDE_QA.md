# Beginner guidance and first-company setup

The owner should be able to follow the real VIT ERP screens without reading a separate manual. This change augments the existing Arabic interface rather than replacing it or changing accounting.

## Test checklist (isolated test company, never production books)

1. New owner signs up and sees the welcome/setup progress with the company name verified from the account. Open the linked company profile, save a real name and return to setup. Example text must never populate/save business data automatically.
2. Phone, address, logo, customers, suppliers and workers are optional: skip, leave, reopen and confirm progress remains scoped to the same company/user. Existing owners can restart help manually without compulsory onboarding; staff cannot see owner setup or restricted forms.
3. Choose product or service. Create a service and verify a warehouse/stock amount is not a requirement. Create a stocked product in a separate test path, then create an actual warehouse and enter the real opening quantity. Opening stock is only verified from an acknowledged matching product/warehouse record; skipping when empty never adds inventory.
4. Save failure, stale/offline read and cancellation do not count as successful setup. Navigation while a form has unsaved changes uses the existing draft guard.
5. On phone and desktop, open every available menu section. Short instructions explain the visible operations; expanded help gives plain Arabic examples. Check that long examples do not hide the actual form or toolbar. A worker only sees sections allowed by the existing permissions.
6. Verify selling, selecting records, existing print choices and other transactional workflows still work unchanged. The guided setup does not create example sales or fabricate payment/stock records.
7. No new Cloud Functions, Firestore rule changes, automatic migrations or production data updates are needed. Check UI tests against synthetic data before deploying the client.

## Validation of this candidate

- Integrated TypeScript, lint, 12 new model tests, 35 existing client tests and a 12-route Expo production web export passed.
- 320px, 390px and desktop contextual guide fixture checked; synthetic 390px setup fixture exercised owner signup-name recognition, contact navigation/save/return, skip, service-only stock exemption, explicit finish once, established owner and worker gating. No HTTP or live Firebase calls. The fixture mimics saved server evidence; it is not a physical-device or production write test.
