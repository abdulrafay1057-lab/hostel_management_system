# Application Submission and Tracking

## Current feature gate

`POST /api/applications` and `POST /api/applications/track` are public routes with separate in-memory rate limits. Before either controller runs, the route requires the canonical identity gate and verifies the six model-declared application indexes plus the two verified-claim reservation indexes. Startup opens the gate only after the database-backed C.3.6.5 migration/readiness verifier confirms identity ownership, completion metadata, and all required indexes. A missing identity state, collection, index, or incompatible definition returns a sanitized `503`. `APPLICATIONS_ENABLED=true` cannot bypass identity readiness. Mongoose automatic index creation remains disabled; routes never create indexes. See [IDENTITY_MIGRATION.md](IDENTITY_MIGRATION.md) for controlled migration and startup procedures.

The application feature is not ready for production traffic until the operator completes the reviewed identity migration/index transition and confirms database-backed startup readiness. The migration inspects legacy data before DDL and stops when normalized ownership conflicts exist. Only its separately confirmed CLI may create missing compatible indexes or remove the two specifically approved obsolete application indexes. No index operation occurs as an application-request side effect. Existing application-independent endpoints remain available if this feature gate fails.

## Academic-session normalization

The approved C.3.3 policy accepts `Fall YYYY` and `Spring YYYY`, case-insensitively, and canonicalizes capitalization and surrounding/repeated whitespace (for example, ` fAlL   2026 ` becomes `Fall 2026`). Other semesters, academic years, and ambiguous aliases are rejected; the year is never inferred from the current date.

Registration numbers retain their trimmed, case-preserving display value for compatibility with Student records. A separate canonical key uses Unicode NFKC normalization, trimming, and lowercase conversion. The academic-session key is normalized after the approved session policy maps aliases. Public submissions may repeat an unverified identity/session combination: these fields have nonunique lookup indexes. Uniqueness is enforced only when an authorized reviewer verifies the identity, by the reserved `IdentityClaim` unique partial index.

## Submission and tracking behavior

Submission accepts only applicant name, registration number, email, phone, department, academic session, and an optional active Hostel ID. Status, timestamps, reference, access secret, and its hash are server controlled. The application record and applicant-attributed Activity event are written in one MongoDB transaction. Only the access-secret hash is persisted. The plaintext secret is returned once, after the transaction helper confirms commit; failed and uncertain commits return no credential.

Tracking accepts an application reference and access secret in a POST body. It does not use JWT authentication. Malformed credentials are rejected before lookup; unknown references and wrong secrets receive the same generic authentication response. Responses are `Cache-Control: no-store` and contain only the applicant-facing projection. Credentials must not be placed in URLs or logs.

## Verification and deployment limits

The automated submission, tracking, privacy, rate-limit, review, decision, correction, index-gate, and transaction tests use isolated mocks and local HTTP requests. They do not prove actual MongoDB unique-index enforcement, concurrent duplicate prevention, transaction rollback, or production index readiness. C.4 frontend work must keep identity verification and correction restricted to authorized reviewers, avoid exposing correction evidence to applicants, and present conflicts without identifying the other claimant. C.5 must verify duplicate unverified submissions, concurrent claim acquisition, same-owner idempotency, verified approval/rejection retention, correction rollback, and physical partial-index enforcement on an isolated transaction-capable replica set. Do not use this feature against the development database until controlled index provisioning and real integration verification are complete.

## Review, verification, decision, and onboarding

All application endpoints remain disabled unless `APPLICATIONS_ENABLED=true` is explicitly configured and the canonical identity readiness gate is open. The feature flag defaults to `false`; setting it to `true` cannot replace the migration, claim-index, or application-index checks. The production flag must remain off until controlled index provisioning and real isolated integration verification have completed. Route factories allow isolated tests to inject readiness gates without changing the live environment.

With the feature enabled, `GET /api/applications` and `GET /api/applications/:id` require Admin, Warden, or Office Staff. The queue accepts only validated `page`, `limit`, `status`, and canonical `academicSession` filters; results sort newest first and `limit` is capped at 100. `PATCH /api/applications/:id/review` uses the same roles and accepts only a transition to `Under Review`, a bounded internal note, and/or explicit institutional identity verification with a short non-sensitive evidence description. Review actors and timestamps come from the authenticated database-backed user. Office Staff cannot decide applications.

`POST /api/applications/:id/decision` requires Admin or Warden. Decisions are terminal: rejection requires a bounded reason; approval requires recorded identity verification and either creates an unassigned Student from the application or explicitly links a matching existing, non-archived Student. The Student and application writes and all required Activity events share one transaction. No User, RegistrationCode, Room, Bed, Allotment, or historical record is created or changed by onboarding. An existing linked student User is not modified.

Student approval now uses indexed canonical claims instead of collection-wide Student/User identity scans. New Students acquire registration and Student-owned email claims in the same transaction as approval. Explicit existing Student links require a non-archived Student with a migrated canonical registration key, matching current registration/email claims, and a consistent linked Student User when present. Missing claims or keys fail closed; approval does not backfill legacy records, create a User, registration code, or housing assignment. Claim indexes are declarations only and must be provisioned and verified by the approved migration/startup process before the identity gate can open.

Applications that conflict with legacy identities must remain unchanged for Admin investigation. Do not delete, reopen, bypass uniqueness, replace submitted identity, or link to a different Student. Credential recovery is not part of this workflow.

## Verified identity reservation and correction (C.3.6.4)

Public application submission never acquires an identity claim. Admin, Warden, or Office Staff may record explicit institutional verification only while an application is Under Review. Verification metadata, bounded history, the unique reserved-claim key, and required Activity events are committed in one transaction. A competing application for the same canonical registration/session receives a generic `409 VERIFIED_IDENTITY_CONFLICT`; both applications remain unchanged by that failed transaction, the existing owner is not disclosed, and the conflicting application remains Under Review for Admin investigation. Repeating verification for the same owner is idempotent and does not replace the original verifier, timestamp, evidence, claim, or audit events.

Approval requires current verified metadata and the reserved claim to belong to that exact application. Approval retains the claim. Rejection is allowed for verified or unverified Under Review applications; verified rejection retains its claim, while unverified rejection creates none. Decisions remain terminal.

The correction endpoint is `POST /api/applications/:id/correct-verification`, authenticated Admin only. Its strict body is `{ "confirmedPreviousVerificationErroneous": true, "correctionReason": "...", "freshEvidenceDescription": "..." }`; `correctionReason` is 3–500 characters and `freshEvidenceDescription` is 3–300 characters after normalization. Both must exclude unnecessary personal or credential data. The current reserved claim must belong to the application. Correction history, claim release, and required Activity events share one transaction; the released claim remains in history and is not transferred. Reviewer responses include bounded verification history; applicant tracking omits verification state, evidence, history, reviewer details, claims, and credentials.

For Under Review, correction marks verification corrected, clears current verifier/time/evidence, preserves the application and review state, and requires fresh authorized verification before approval. For Rejected, correction preserves the terminal decision, rejection reason, original verifier metadata, Student link, and credentials while appending correction history and releasing the claim. Approved applications fail closed with `409` and no writes because a separate institutional Student remediation procedure is required. No decision is reopened, Student is deleted/reassigned, or housing/account data is changed by this endpoint. Credential recovery does not correct identity or transfer claims.

### Application index transition

Old unconditional unique indexes `{ registrationNumber: 1, academicSession: 1 }` and `{ registrationNumberKey: 1, academicSessionKey: 1 }` prevented legitimate duplicate unverified submissions. The application indexes retain unique `{ applicationReference: 1 }` and `{ accessSecretHash: 1 }`, but make both identity/session lookup indexes nonunique. Status/submission-time and Student-link lookup indexes remain nonunique. The authoritative verified reservation uses `IdentityClaim` indexes: unique `{ kind: 1, normalizedValue: 1 }` partial `{ state: 'reserved' }`, and unique `{ kind: 1, ownerType: 1, ownerId: 1 }` partial `{ state: 'reserved', kind: { $in: ['email', 'verified_application'] } }`, both with simple collation. Startup readiness rejects missing/incompatible definitions and detects either obsolete unconditional unique application index. The controlled `migrate:identity` CLI performs the reviewed transition; routes and server startup do not create or synchronize indexes.

## Lost applicant access recovery (C.3.4)

`POST /api/applications/:id/recover-access` is available only when `APPLICATIONS_ENABLED=true` and all six application indexes plus both verified-claim indexes pass readiness. It requires a current authenticated Admin account; Warden, Office Staff, legacy Staff, Students, unsupported roles, and public applicant tracking credentials cannot authorize it. The authenticated endpoint has a separate in-memory limit of five requests per 15-minute window per client IP. The limit is process-local, so deployments with multiple API instances should enforce an equivalent shared edge limit; the server-side Admin check remains mandatory.

The strict JSON body is `{ "identityVerification": { "confirmed": true, "applicantMatchConfirmed": true, "evidenceDescription": "..." } }`. Both confirmations must be fresh for each recovery. The Admin must verify the claimant against a trustworthy institutional record and verify the claimant is the person associated with the submitted application. Knowing the reference, registration number, email, a previous review verification, or an old secret is not sufficient. The bounded evidence description must be non-sensitive; do not put identity numbers, documents, emails, passwords, references, or access secrets in it. No identity documents are uploaded. Recovery neither acquires nor corrects application identity claims.

The server generates a new 256-bit random access secret and stores only its hash. A conditional update matching the exact previously read hash acts as a credential-version compare-and-swap; concurrent recoveries based on the same prior credential cannot both replace it. Rotation metadata and a dedicated `application.access.recover` Activity event, including the approved verification description, share one MongoDB transaction. The plaintext secret is returned once, with `Cache-Control: no-store`, only after a confirmed commit. It is never logged or persisted. The previous secret stops working after a successful commit. Recovery creates no JWT or User session and does not change application status, applicant data, review/decision history, Student linkage, or related records. Terminal applications may recover tracking access without being reopened.

If the transaction outcome is uncertain, the API returns no secret and does not assert success or rollback. An Admin must independently re-verify the claimant and perform a fresh recovery before communicating a credential; this fresh recovery rotates from whichever hash is then current. Failed required Activity writes abort the credential update. Transaction unavailability is reported safely and never falls back to a non-transactional write.

Recovery does not correct or transfer fraudulent/conflicting application identity. If the claimant cannot be reliably associated with the submitted identity, stop and hold the case for Admin investigation. HMS-032 (canonical Student identity races across application approval and ordinary Student/account creation) remains a mandatory feature-activation blocker for C.3.6/C.6; credential recovery does not address or waive it.

## Institutional roles and account provisioning (C.3.5)

The canonical authenticated roles are `admin`, `warden`, `office_staff`, `security_staff`, `university_management`, and `student`. Legacy `staff` remains accepted as a temporary operational compatibility role; existing User documents are not remapped automatically. Authentication middleware reloads the current User and role from MongoDB on each authenticated request, so an already-issued seven-day JWT does not preserve a former role after an account role change or disablement. C.3.5 does not migrate any existing accounts or change the dedicated Admin CLI.

Only Admin can use the institutional account endpoints:

- `GET /api/accounts/staff` lists `warden`, `office_staff`, `security_staff`, `university_management`, and legacy `staff` accounts, with password hashes excluded.
- `POST /api/accounts/staff` accepts exactly `{ "name", "email", "password", "role" }`. The role is required and must be one of `warden`, `office_staff`, `security_staff`, or `university_management`. New `staff`, Admin, Student, Applicant, and unknown roles are rejected. Email is trimmed and normalized to lowercase; unexpected fields are rejected. New passwords use the existing 15–128 Unicode code-point policy and existing asynchronous password hash utility. The response includes the actual role but never credential material.
- `PATCH /api/accounts/staff/:id/disable` disables an existing managed institutional or legacy staff account. Admin and Student targets, invalid IDs, self-disable, and already-disabled targets are not accepted. Disabling changes only `isActive`; account and historical references remain present. Required Activity logging shares the account transaction. There is no reactivation or role-change endpoint in this scope.

Account creation checks the User collection and existing Student email before insert, and safely maps a duplicate User unique-index race to a conflict. Separate User and Student collections cannot enforce global email uniqueness atomically with these checks. This is the C.3.5 identity limitation registered as HMS-032; these pre-insert scans do not guarantee cross-collection uniqueness under concurrent writes. The canonical identity claim/index correction is still required before application activation.

### Legacy Staff migration compatibility (D42)

The temporary compatibility role retains Student management (but not Student archival), operational Hostel/Room inventory viewing and allotment allocation/transfer/release, check-in/out, payment, and maintenance permissions. It does not receive application review, application decision, account administration, Activity, registration-code issuance, or Admin-only operations. Migration to `office_staff` belongs to the separately approved C.6 work and must preserve User `_id`, linked `studentId` where applicable, `passwordHash`, `isActive`, timestamps, and all references from Activity and operational/history records. Because authorization reads the current database role, updating the role affects existing JWTs on their next authenticated request without requiring token role claims to be trusted. Before migration, inventory the exact legacy account IDs, active states, linked Student IDs and historical references; do not infer or bulk-remap roles from account names.

### HMS-032 identity-writing path inventory for C.3.6

The future canonical identity integrity correction must cover every writer, not only application approval:

- Ordinary Student creation: `POST /api/students` (`studentController.createStudent`).
- Student identity/contact updates: `PATCH /api/students/:id` and Student self-service update in `studentController.updateStudent`.
- Application approval/onboarding: `applicationReviewController.decision` and its Student creation/link logic.
- Student account linking during public registration-code redemption: `authController.register`.
- Institutional account creation: `accountController.createStaffAccount` (the current Student-email precheck is not a global guarantee).
- Admin account provisioning: `provisionAdmin.js` (must remain Admin-only and be included in shared email-claim rules if it can accept an email colliding with a Student).
- Development sample creation: `seed.js` (must preserve the same canonical identity invariant when it writes Users or Students).
- Student archival and linked-account disable/unlink: `studentController.deleteStudent`; this must release identity claims according to the eventual approved policy without deleting historical records.

Do not activate public application traffic on the assumption that the existing per-path scans prevent concurrent cross-collection conflicts. C.3.6 must define the canonical identity key, perform duplicate preflight/reconciliation, and make all applicable writers claim it consistently before HMS-032 can be considered resolved.

The recovery tests use in-memory model and transaction doubles plus local HTTP routing. They verify application behavior and conditional-update intent, but do not prove MongoDB transaction isolation, rollback, unique-index enforcement, or real concurrent recovery outcomes. Verify transaction rollback and concurrency on an isolated transaction-capable MongoDB replica set before enabling application traffic.
# Academic session registry

The Academic Session domain uses canonical names in `Spring YYYY` or `Fall YYYY`
form, required inclusive start/end calendar dates stored at UTC midnight, and a
`Draft → Active → Closed` lifecycle. Only one session may be Active; the database
enforces this with a partial unique index. Closed sessions are terminal and do
not terminate accommodation or block settlement of historical fees.

Applications, Allotments, and Renewal Requests retain their existing session
strings. They are not automatically mapped to Academic Session records; historical
values must remain unchanged unless an explicitly reviewed mapping is approved.
The required unique name and single-Active indexes are part of guarded database
index readiness and must be prepared through the existing additive deployment
procedure before enabling session management. Session API authorization and
transactional activation are described below.
## Academic session API and workflow integration

Academic sessions are managed at `/api/academic-sessions`. Admins create and edit Draft sessions, list and inspect session history, activate a Draft, and close the Active session. The minimal `GET /api/academic-sessions/current` response exposes only the current session name, semester, year, date range and status for the public application form and other session readers; it returns a clear not-configured response when no session is Active. Session changes and their Activity events commit in one transaction. A unique partial index permits only one Active session, and Closed sessions cannot be reopened.

New public application submissions must identify the Active session, and the server persists both its canonical name and `academicSessionId`; a conflicting client session is rejected. Student renewal requests retain their requested next-session string and also store the canonical Active session ID at submission. Both submission paths conditionally increment the Active session's internal fence in the same transaction, serializing submissions against closure. Application review retains the original reference, renewals retain it on the request and propagate it when extending an allotment, and transfer operations preserve the source allotment reference. Historical string-only application, allotment and renewal records remain unchanged; session closure does not retarget pending records or end accommodation. Existing application review and transfer routes retain their established authorization; only Admin can manage sessions.
