# Fee Structures and Liabilities

## Scope and roles

The `/api/fees` API supports fee configuration, explicit assessment, payment settlements, receipts, and settlement reversals. Admin can configure/assess and reverse; Admin and Office Staff can read liabilities and record settlements; Students can view only their own liabilities and receipts. Other roles have no financial access. Historical Payment conversion, discounts, waivers, late fees, and refund disbursement are not supported.

## API contracts

- `GET /api/fees/structures` — Admin, bounded pagination; optional `academicSessionId` and `isActive` filters.
- `POST /api/fees/structures` — Admin; accepts `academicSessionId`, `name`, `category`, optional `description`, decimal PKR `amount`, date-only `dueDate`, and optional `isActive`.
- `PATCH /api/fees/structures/:structureId` — Admin; updates allowlisted structure details. There is no delete operation.
- `POST /api/fees/liabilities` — Admin; accepts only `studentId` and `feeStructureId`. Assessment requires an Active session, an eligible linked non-archived Student, and an active fee structure for that session.
- `GET /api/fees/liabilities/me` — Student, bounded own-history listing.
- `GET /api/fees/liabilities` — Admin or Office Staff, bounded listing with optional Student/session filters.
- `GET /api/fees/liabilities/:liabilityId` — Admin/Office Staff; Student access is ownership-scoped and returns not found for another Student's liability.
- `POST /api/fees/liabilities/:liabilityId/settlements` — Admin or Office Staff; accepts a positive decimal PKR `amount` and `method` (`Cash`, `Bank Transfer` or `Bank Deposit`). Bank methods require `bankReference`. Every request requires an `Idempotency-Key` header, included in the explicit CORS allowlist for browser preflight.
- `GET /api/fees/receipts` and `GET /api/fees/receipts/:transactionId` — Admin or Office Staff, bounded list and receipt detail.
- `GET /api/fees/receipts/me` — Student, bounded own receipts only.
- `POST /api/fees/settlements/:transactionId/reverse` — Admin only; accepts a mandatory reason.

Amounts are submitted as positive PKR rupees with at most two decimal places, converted using integer arithmetic to safe integer paisa, and returned as paisa. Categories are Hostel Accommodation Fee, Admission Fee, Security Deposit, Utility Fee and Other. Due dates are `YYYY-MM-DD` calendar dates stored at UTC midnight. An amount above the safe integer-paisa range is rejected; the API does not introduce a separate business maximum.

## Financial integrity

Each liability snapshots its assessed amount, category, description, currency, due date, Student, session, fee structure, assessing actor and assessment time. Its initial settled amount is zero. Outstanding amount is assessed minus settled; overdue amount equals outstanding only after the due-date calendar day in `Asia/Karachi`. No existing Payment record is converted or changed.

The unique `(studentId, academicSessionId, feeStructureId)` index prevents duplicate assessments. Assessment conditionally increments the Active session's submission fence and the selected active structure's assessment fence in the same transaction. Structure edits use a revision-checked update to the same structure document. These shared writes make session closure or concurrent structure changes conflict with assessment instead of allowing a stale decision. Required Activity records are written in the same transaction; failure aborts the financial operation. Client-supplied balances, ownership, currency, actors and audit timestamps are rejected.

Settlements are stored in the existing Payment collection with `recordType: fee_settlement`; legacy rows remain identifiable and unchanged. Settlement amounts and liability balances are integer paisa. Each settlement uses a server-allocated existing `TX-` identifier. A persisted idempotency key makes identical retries return the original receipt without a second balance update; reuse with different details conflicts. Bank references are NFKC-normalized, whitespace-collapsed and uppercased, then protected by a partial unique index. A conditional transaction update prevents concurrent partial settlements from exceeding the liability. Reversals are Admin-only, apply once to the entire original settlement, retain the original record and store actor, reason and timestamp while restoring the outstanding liability. A reversal is an accounting correction only; no refund is initiated.

Legacy `/api/payments` reads exclude managed settlement records. Legacy creation rejects settlement fields, and legacy status updates conditionally exclude settlement records. Existing Payment transaction IDs and numerical amounts are not rewritten. New fee settlements do not enter legacy payment results or totals.

## Index preparation

Startup readiness requires the FeeStructure listing index, three FeeLiability indexes (unique Student/session/structure, Student due-date history and session due-date listing), and four settlement Payment indexes: unique partial idempotency key, unique partial normalized bank reference, Student receipt listing and FeeLiability settlement history. These indexes are included in the existing guarded additive housing index preparation and migration inventory. Existing deployments must use the established guarded migration/index preparation workflow and verify compatibility/readiness before startup; the application does not synchronize or replace indexes automatically.

Fee liabilities and settlement/reversal records are retained as financial history. Settlement, balance adjustment, identifier allocation, and required Activity logging occur in one transaction. Reversal preserves the original settlement and restores the liability balance once; it does not assert or perform an external refund.

## H.8 final regression evidence

The full serial financial integration coverage passed as part of **120/120** integration tests with native exit code **0** against the isolated integration database. It includes session-bound assessment, duplicate assessment prevention, integer-paisa reconciliation, idempotency retries, bank-reference uniqueness, settlement/reversal authorization, receipt ownership, rollback, and legacy Payment separation. The backend offline suite passed **433/433**; the CORS/security regression confirmed browser-style settlement preflight allows `Idempotency-Key` only for configured origins. These are automated results; no new browser or Compass session was performed for H.8.
