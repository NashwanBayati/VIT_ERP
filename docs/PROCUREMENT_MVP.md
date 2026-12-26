# Procurement MVP — staged only

This draft builds on the server-v2 release candidate. **Do not enable on any real company yet. Do not deploy from this branch.** A trusted server-side finance-control setting `financeControl/config.procurementMvpEnabled === true` is required in addition to `mode === 'server-v2'` and an active owner/admin; the client cannot set it. Leave this second flag absent/false even after finance-v2 cutover until corrections, reconciliation, ergonomics and business policy have been validated.

## Separate document lifecycle

- Purchase orders (draft, edit, approve, optional cancel before receipt or close remaining quantity after partial receipt). These are commitments and expected prices only, not stock, expenses, payables or payments.
- Goods receipts (partial/full, registered active warehouse/products, exact remaining quantities, atomic inventory movement and stock). Neither a debt nor a payment is created. The receipt is immutable; its separate state tracks billed quantities. Unbilled receipts can be reversed only with an explicit reason, sufficient physical stock, current revision and a separate reversal document/movements. A billed receipt cannot be reversed.
- Supplier invoices: original vendor number normalized and unique per supplier, receipt-linked quantities, active supplier, actual line price and stored discounts, immutable posted document, separate payable projection. No inventory quantity or valuation update, no expense automatically and no cash movement. Backend supports multiple receipt references; the first mobile UI bills one receipt at a time (do not duplicate a vendor invoice number to work around that).
- Supplier payments: actual cash or bank transfer already made outside VIT, explicit confirmation, exact amount against outstanding bill, immutable payment event, atomic payable reduction. No bank service, no automatic transfer. Historical original bill amounts are preserved. No inferred refunds or reconstructed legacy balances.

Owner/admin-only read and trusted-server writes, with tenant-scoped documents, revision locks, immutable request/digest/actor journal, and transaction-safe idempotency. Client reports connection/uncertainty explicitly; use same-request recovery in the shell, then refresh; never create a new command in place of an uncertain existing one. Paged lists are labeled loaded-only and payable view is a filter of loaded invoice documents, not a complete aging or account balance.

## Required before real activation

1. Linked immutable supplier credit notes and billed goods returns, correction and reversal of posted supplier payments/invoices with meaningful signed cash/AP events, authorization and period policies. Until then such actions are intentionally blocked; posted documents cannot be deleted/edited.
2. Accounting review of any inventory valuation/cost method, tax/rounding requirements, supplier statement and opening payable process. No changes/migration of historical inventory valuation or existing company records are included; do not infer tax compliance.
3. Review finance v2 gate and Firestore rules/indices in a separate synthetic test project, reconciliation/reporting of supplier payment events and purchase receipt movements, and mobile real-device checks. Cash/bank reports must show supplier payments as distinct actual outflows only after integration.
4. Integration with stock transfer/count and read-only ledgers under the same server command gate. Procurement inventory movements use `purchase_receipt` / `purchase_receipt_reversal` with signed integer quantity, before/after, request ID and document reference. Reversal references the separate reversal record; no historical relabeling. Read-only reference routes: `/procurement?receiptId=<receiptId>` and `/procurement?reversalId=<reversalId>`, restricted to active owners/admins and verifying the reversal's linked original receipt/state.
5. Provide combined-receipt bill UI, supplier scoped search/date ranges and complete authorized statement/report before claiming a full AP workspace. The draft supports paged records, exact selected documents, local search and mobile transaction forms, not complete financial reporting.

No deployment, migration, production data changes, or physical bank transactions are part of this draft. Emulator tests use only synthetic companies and records.
