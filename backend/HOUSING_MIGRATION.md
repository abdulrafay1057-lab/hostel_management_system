# Canonical Hostel, Bed, and Allotment Migration

HostelService and ServiceRequest add three non-unique required indexes.
The guarded housing index plan includes them and preserves their records.
See HOSTEL_SERVICES.md for definitions and preparation restrictions.

`backend/scripts/migrateHousing.js` is the explicit migration utility. Importing
it does not connect to MongoDB or execute the CLI. Normal server startup does
not run it. Startup remains fail-closed until the required canonical housing
records and all 35 required indexes are ready.

## Approved targets

The utility accepts only these complete URI identities. It reads only the
dedicated `HMS_HOUSING_MIGRATION_URI` variable and never loads `.env` or falls
back to `MONGO_URI`.

| Target | `NODE_ENV` | URI | Expected topology |
| --- | --- | --- | --- |
| Development | `development` | `mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs` | Single writable member in `hmsDevRs` |
| Rehearsal | `test` | `mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs` | Single writable member in `hmsTestRs` |
| Demo | `test` | `mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs` | Single writable member in `hmsTestRs` |
| Demo v2 | `test` | `mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs` | Single writable member in `hmsTestRs` |

Credentials, alternate hosts/ports/databases, URI options, and standalone
MongoDB are rejected. The utility independently verifies the connected
database identity, replica-set name, sole healthy primary member, and a
read-only transaction probe. It closes no unrelated connection and never
attempts topology reconfiguration. The migration transaction uses snapshot
reads, majority writes, primary preference, and a bounded commit time.

The `demo` and `demo_v2` targets are separately guarded, exact-name
empty-database bootstraps, not a way to reinitialize a populated demo. They
require `NODE_ENV=test`, the exact target URI
in `HMS_HOUSING_MIGRATION_URI`, `APPLICATIONS_ENABLED=false`, and explicit
`--confirm-target=DEMO:hms_demo`, `--demo-bootstrap-confirmed`, and
`--application-traffic-disabled-confirmed` flags for apply. Identity bootstrap
must already be complete and the approved demo counter initializer must have
created or verified both counters. The migration refuses nonempty or
inconsistent inventory. It does not seed sample records or provision an
administrator. See `IDENTITY_MIGRATION.md` for the preceding identity
initialization procedure. Do not use this target as a substitute for the
development or integration database.

For an empty demo, follow the documented identity initialization, demo counter,
and housing initialization sequence in `IDENTITY_MIGRATION.md` in that order.
The housing apply is refused unless application traffic is disabled and the
exact demo target is explicitly confirmed (for `hms_demo_v2`, use
`--target=demo_v2` and `--confirm-target=DEMO_V2:hms_demo_v2`). It creates H01 after the preceding
identity and counter prerequisites succeed; it does not provision an
administrator or sample inventory.

#### Populated completed demo: guarded index preparation

The empty-demo bootstrap policy remains unchanged. Never use
`--demo-bootstrap-confirmed` to authorize changes to a populated database. A
separate `prepare:demo-v2:completed-indexes` command supports only the
completed canonical `hms_demo_v2` state. It requires the exact migration URI,
`NODE_ENV=test`, `APPLICATIONS_ENABLED=false`, explicit application-writer
quiescence and target/backup confirmations, plus an exact-SHA-256-verified
manifest under `%LOCALAPPDATA%\HMS-Mongo-Backups`. The manifest must identify
the exact demo URI, a nonempty age passphrase-encrypted archive with matching
size and SHA-256, owner-confirmed successful dump/encryption/authenticated
decryption exit codes, a restricted ACL inventory, and no restore-test claim.
The owner-approved file-encryption storage exception is documented in
`BACKUP_RESTORE.md`; a separate confirmation flag makes its limited use
explicit.

The dry run is read-only and requires the backup and traffic confirmations. It
accepts only canonical housing classified `complete`, canonical identity data
that passes the complete ownership/claim consistency analysis with exactly
one completed identity migration record, valid counters, all eight original
indexes, and a required-index plan containing no missing indexes except the
two predefined AuthSession indexes. Any other missing or incompatible
identity index is rejected. Apply requires the same checks plus
`--completed-state-index-preparation-confirmed`, then requires full identity
database readiness after index creation. Normal application startup continues
to require all AuthSession indexes before serving requests. Dry run reports the
exact plan and a private-data-free document fingerprint. It issues
only the compatible AuthSession `createIndex` operations; if the
`authsessions` namespace is absent, MongoDB creates it as the necessary empty
namespace for the first index command. No other collection is created, and no
business document, counter, activity, or completed migration metadata is
written. No index is dropped, replaced, or synchronized.

After DDL, the utility rechecks identity and housing readiness, fingerprints
all documents before and after, compares counters and canonical housing
inventory, and verifies that every prior physical index is unchanged and the
only additions are the exact planned AuthSession indexes plus MongoDB's
automatic unique `_id_` index when the empty `authsessions` collection is
first created. Index DDL is additive and cannot be rolled back: if a process
stops midway or post-checks fail, keep writers quiesced and inspect state
read-only before another run.
The mode rejects non-demo targets, bootstrap/legacy/partial/contradictory
states, unexpected missing indexes, incompatible AuthSession definitions,
invalid backup evidence, and any unexpected physical-index delta.

PowerShell command syntax (review the dry-run output before apply):

```powershell
$env:NODE_ENV = 'test'
$env:HMS_HOUSING_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs'
$env:APPLICATIONS_ENABLED = 'false'
$env:HMS_HOUSING_BACKUP_MANIFEST = 'C:\Users\<owner>\AppData\Local\HMS-Mongo-Backups\hms_demo_v2-<timestamp>\backup-manifest.json'
$env:HMS_HOUSING_BACKUP_MANIFEST_SHA256 = (Get-FileHash -LiteralPath $env:HMS_HOUSING_BACKUP_MANIFEST -Algorithm SHA256).Hash
$confirmations = @('--confirm-target=DEMO_V2_COMPLETED_INDEXES:hms_demo_v2', '--application-traffic-disabled-confirmed', '--verified-backup-confirmed', '--demo-file-encryption-exception-confirmed')
npm.cmd run prepare:demo-v2:completed-indexes -- --mode=completed-index-dry-run @confirmations
# Proceed only if the complete state is valid and the plan is exactly the approved AuthSession indexes:
npm.cmd run prepare:demo-v2:completed-indexes -- --mode=completed-index-apply @confirmations --completed-state-index-preparation-confirmed
```

Use the apply command only in an approved maintenance window after confirming
all writers are stopped or quiesced. Preserve the manifest and backup; never
run the bootstrap `apply` command against this populated database.

The owner-authorized `hms_demo_v2` preparation completed on 2026-12-12. The
first apply created the two planned AuthSession indexes and MongoDB's
automatic `_id_` index, then returned a post-check error because the verifier
had not yet allowed that automatic index. A read-only inspection confirmed
that only those three indexes had been added and that the database contents,
counters, and completed identity metadata were unchanged. The verifier was
corrected and covered by 18/18 focused migration tests; a subsequent apply-mode
verification returned `no-op` with exit code 0. Final demo inventory was 35/35
required indexes, 24 collections, 138 documents, 71 physical indexes, and zero
AuthSession documents. The document fingerprint matched the dry-run value;
pre-existing index definitions, counters (payment 7, maintenance 0), and
completed identity metadata were preserved. This record applies only to the
authorized fictional demo database and does not certify production readiness.

## Preflight and migration behavior

Before the first migration write, the utility:

1. Requires an explicit target, mode, environment, and exact target URI.
2. Verifies transaction-capable replica-set topology and the actual connected
   database identity.
3. Reads existing Hostel, Room, Bed, Allotment, Student, payment, maintenance,
   counter, and protected-record inventory. No credentials or personal records
   are printed.
4. Requires both pre-existing identifier counters to be nonnegative safe
   integers and not behind the highest valid numeric payment (`TX-`) and
   maintenance (`MR-`) suffixes. It never initializes or changes counters.
5. Verifies all eight original unique indexes, including global unique
   `Room.number`. It plans the five additive housing indexes plus pending
   renewal and transfer request indexes:
   `Hostel.code`, `Room(hostelId, number)`, `Bed(roomId, label)`, and the two
   active-Allotment partial unique indexes, plus unique
   `RenewalRequest.studentId` and `TransferRequest.studentId` where `status` is
   `Pending`. Existing compatible indexes are preserved. Missing
   canonical/request collections and indexes may
   be added; no index is dropped, replaced, or synchronized.
6. Validates all legacy Student-to-Room and Room occupant/count/status
   projections. Duplicate Room numbers, archived assigned Students/Rooms,
   inconsistent snapshots, unavailable Beds whose physical identities are
   unknown, and partial canonical state fail closed before migration writes.

The migration transaction creates active Hostel `H01` named `Harbor Hostel`,
adds `hostelId` to existing Room documents without changing their `_id` or
other fields, generates one alphabetical canonical Bed per capacity unit, and
creates active `legacy-unresolved` Allotments for existing assigned Students.
Unresolved Allotments do not have `bedId`, `assignedAt`, or an invented
academic session. No physical Bed identity or historical date is inferred.
Other Student, User, payment, maintenance, check-in, registration-code,
activity, and counter records are preserved; migration creates no synthetic
Activity records and does not alter counters.

Index and collection preparation is additive and occurs before the business
transaction. Those metadata changes can persist if the later transaction
aborts. Business records are re-read in the transaction, compared with the
preflight fingerprint, migrated, and validated before commit. If a commit
result is uncertain, do not rerun automatically: keep HMS stopped and perform
read-only state verification first. If a confirmed transaction aborts, the
business writes roll back; already-created housing indexes/empty collections
remain safe and a later dry run reports current state.

An already complete, consistent database is a no-op. A partial or contradictory
canonical state is never automatically repaired. The utility is bounded to
10,000 document writes per transaction; larger databases require separately
reviewed batching rather than raising the limit casually.

## Approved development inventory reference

The approved read-only inventory recorded before this utility was implemented
contained 9 Students, 9 Rooms, 5 Users, 10 Payments, 8 Maintenance tickets, 2
check-in records, 3 registration codes, 44 Activities, and 2 identifier
counters (92 existing records total). The 9 Rooms had 27 capacity, 9 occupied,
and 0 unavailable units; all 9 Student-to-Room projections agreed. The
preflight therefore plans 1 H01 Hostel, 27 Beds, and 9
legacy-unresolved Allotments. Payment and maintenance counter sequences are 2
and 3. These are a reference snapshot, not hardcoded migration assumptions:
the utility computes its plan from the currently approved target and blocks
if its live preflight no longer satisfies the preservation rules.

## Transitional role availability

Existing `staff` accounts remain valid and provide Office Staff operational
permissions, including viewing and allocating available Beds. Admin/Warden-only
Hostel and inventory management and Bed maintenance transitions are enforced by
the backend. There is no application workflow to create Warden, Security Staff,
or University Management accounts, and no role migration is performed. Those
role-specific account provisioning and frontend workflows require a separately
approved deployment plan. Public registration remains Student-only; the Admin
CLI creates Admin accounts only.

## Housing API surface

| Capability | API | Authorized roles |
| --- | --- | --- |
| List/create Hostels | `GET/POST /api/hostels` | Admin/Warden manage; operational roles view; Student receives own Hostel only |
| Edit/archive Hostel | `GET/PATCH /api/hostels/:hostelId`, `POST .../:hostelId/archive` | Admin/Warden manage; Student detail is restricted to own Hostel |
| List Hostel Rooms | `GET /api/rooms/hostel/:hostelId` | Admin, Warden, Staff, Office Staff |
| Create/update/archive Room | `POST /api/rooms`, `PATCH /api/rooms/:roomId`, `POST .../:roomId/archive` | Admin/Warden |
| List Beds | `GET /api/beds/rooms/:roomId` | Admin, Warden, Staff, Office Staff |
| Block/restore/archive Bed | `PATCH /api/beds/:bedId/maintenance`, `POST .../:bedId/archive` | Admin/Warden |
| Create/release/transfer allotment | `POST /api/allotments`, `POST .../:allotmentId/release`, `POST .../:allotmentId/transfer` | Admin, Warden, Staff, Office Staff |
| Resolve unresolved legacy assignment | `POST /api/allotments/:allotmentId/resolve-legacy` | Admin/Warden |
| List Student allotments | `GET /api/allotments/students/:studentId` | Admin, Warden, Staff, Office Staff |
| Own allotment history | `GET /api/allotments/me` | Authenticated Student; derives identity from the authenticated account |

The existing room-number assignment and check-in routes remain compatibility
interfaces. They reject ambiguous room numbers and resolve canonical
Student/Room/Bed records server-side. A Student cannot select or change an
assignment.

## Commands

Run from a dedicated PowerShell terminal during an approved maintenance window.
Stop/quiesce application writes first and complete a fresh verified backup as
described in the repository's [backup and recovery guide](../BACKUP_RESTORE.md).
Do not run these commands from the Codex sandbox or point them at any other URI.

```powershell
$env:NODE_ENV = 'development'
$env:HMS_HOUSING_MIGRATION_URI = 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs'
npm run migrate:housing -- --target=development --mode=dry-run
```

Review the sanitized counts and the five-index plan. Apply only after an
independently verified backup, stopped writes, and explicit target confirmation:

```powershell
npm run migrate:housing -- --target=development --mode=apply --confirm-target=DEVELOPMENT:hostel_management_system --maintenance-window-confirmed --verified-backup-confirmed
```

The rehearsal target is separate from development and production. Use the
following only after preparing the disposable database with the approved
legacy snapshot, its original eight indexes, and both counters:

```powershell
$env:NODE_ENV = 'test'
$env:HMS_HOUSING_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs'
npm run migrate:housing -- --target=rehearsal --mode=dry-run
npm run migrate:housing -- --target=rehearsal --mode=apply --confirm-target=REHEARSAL:hms_test_housing_migration
```

The self-contained rehearsal suite is deliberately separate from `npm test`
and the general `test:integration` suite. It requires an empty dedicated
rehearsal business inventory before writing anything. It independently checks
the exact database and topology, prepares the eight original compatible
indexes additively, then creates a synthetic legacy snapshot (9 Students, 9
Rooms, capacity 27, 9 occupied, 0 unavailable, 5 Users, 10 Payments, 8
Maintenance tickets, 2 Check-in records, 3 Registration codes, 44 Activities,
and counters 2/3). It does not copy development rows or personal information.

In one test lifecycle it verifies dry-run immutability, injects a transaction
failure and checks rollback, runs the migration, checks persisted projections
and protected-record hashes, then confirms a repeated apply is a no-op. The
suite preassigns and tracks every synthetic ObjectId before its first insert;
it also tracks the exact Hostel, Bed, and Allotment IDs created by migration.
Its `finally` cleanup deletes only those `_id` values in dependency order and
verifies they are gone. It never uses broad deletion. Fixture counter documents
are removed because they were created by this run in an initially empty
database; no counter allocation or reset occurs. Collections and compatible
indexes intentionally persist, including the five canonical housing indexes
and pending renewal/transfer indexes after successful migration. The next run may reuse
those indexes but requires the business inventory to be empty again. If a
process is interrupted before
`finally` executes, the next run fails its empty-inventory guard; inspect and
clean only the documented fixture IDs under a separately approved procedure.

```powershell
$env:NODE_ENV = 'test'
$env:HMS_HOUSING_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_test_housing_migration?replicaSet=hmsTestRs'
npm run test:integration:housing-migration
```

The integration test's injected failure verifies actual MongoDB transaction
rollback; this is not covered by mocked tests. It hashes protected record
snapshots in memory to compare before/after state without displaying personal
data. Do not run it against development or `hms_test_integration`: exact
environment, host, port, database, and replica-set guards reject those targets.

## Post-migration verification

After an `applied` result, keep application traffic stopped until the utility's
post-commit verification succeeds. Then review the sanitized output and run the
normal read-only startup checks for all 35 indexes, counters, and housing
projections. Resolve each `legacy-unresolved` assignment only after an
authorized operator physically verifies the student's actual Bed. Do not
fabricate a Bed, assignment date, academic session, payment link, or historical
Activity entry. If the utility reports an uncertain commit, partial state, or
post-commit readiness failure, preserve the backup and investigate read-only;
do not retry, repair, or restart HMS until the state is understood.

## Renewal domain foundation

`RenewalRequest` is a separate accommodation workflow and is not an admission
`HostelApplication`. Each request references its Student and the active
canonical Allotment, records a requested academic session and proposed
accommodation end date, and has a `Pending`, `Approved`, `Rejected`, or
`Cancelled` lifecycle. Mongoose timestamps record creation/update time;
decision and cancellation actors/times are stored separately. Rejections
require a reason. The domain transition validator permits only Admin/Warden
decisions and cancellation by the Student who owns the pending request. Office
Staff may view requests but cannot decide them. Submission binds the request to
the authenticated, non-archived Student and that Student's active allotment.
The `/api/renewals` API and role-aware frontend support Student submission,
history and pending cancellation, plus Admin/Warden decisions and read-only
Admin/Warden/Office Staff review.

At most one `Pending` renewal may exist per Student. The physical unique index
is `{ studentId: 1 }` with `unique: true` and partial filter
`{ status: 'Pending' }`. It is included in the existing guarded housing
migration's additive index preparation and in startup readiness; automatic
Mongoose index creation remains disabled. This means an already initialized
database will remain closed at startup until the index is explicitly prepared.
For an already canonical database, first dry-run the documented migration and
confirm the only new plan consists of the request indexes (or review any other
reported work). Then, during the existing approved maintenance window with the required
verified backup and target confirmations, run the documented `apply` command.
The apply path prepares missing request indexes additively and the completed
housing state then returns a no-op without business-record changes. If index creation finds
duplicate pending requests, it fails without dropping/replacing indexes;
investigate those requests and resolve them only under an approved policy before
retrying. Do not manually remove indexes or records to force readiness.

Allotment has optional `accommodationEndDate`. It has no default and is not
required, so existing allotments with unknown or untracked end dates remain
valid and are not backfilled. Renewal approval extends the existing active
Allotment without changing its Bed. The decision transaction revalidates the
same Student-owned active Allotment, and serializes against competing release
or transfer changes; required Activity writes share the workflow transaction.
Request submission, cancellation, approval and rejection are logged.

## Transfer request domain foundation

`TransferRequest` is separate from admissions applications and renewal
requests. It immutably references the requesting Student, source canonical
Allotment, and requested destination Bed. Requests use the `Pending`,
`Approved`, `Rejected`, and `Cancelled` lifecycle, with creation/update
timestamps and separate decision or cancellation actor/time metadata.
Students may request transfers only from their own active verified allotment
and may cancel only their own pending request. Admin and Warden may approve or
reject; Office Staff may view but cannot decide. Rejection requires a reason.
At most one pending transfer request is permitted per Student. Destination Bed
availability and eligibility must be rechecked at approval time; the domain
validator intentionally does not treat request-time availability as a
reservation.

The physical uniqueness constraint is `{ studentId: 1 }`, `unique: true`,
with partial filter `{ status: 'Pending' }`. It is included in startup index
readiness and the existing guarded additive housing index preparation. For an
already initialized database, follow the same maintenance-window, backup,
dry-run, and explicit apply procedure described for the renewal pending
index. The apply/no-op path adds the missing compatible index without dropping
or replacing existing indexes. Startup remains closed until all 35 required
indexes pass readiness. The `/api/transfers` API and role-aware
frontend support Student requests/history/cancellation and Admin/Warden
approval or rejection; Admin, Warden and Office Staff can review, with Office
Staff read-only. Rejection requires a reason.

Approval revalidates the pending request, source active Allotment and
destination Bed inside the transaction and reuses
`transferStudentAllotment`. Source release, destination allocation,
relationship projections and required Activity writes are atomic. The new
Allotment preserves the source's optional `accommodationEndDate`; no request
reserves a destination Bed before approval. Concurrent approvals, cancellation,
release, renewal and operational transfer are covered by the real integration
suite; the Pending-only partial unique indexes are verified physically there.

## Renewal and transfer deployment status

The two pending-request indexes must be prepared through the existing guarded,
additive housing migration procedure before application startup. It validates
the intended database and never drops or replaces an incompatible index;
startup readiness fails closed until all required indexes pass. The inventory
currently contains 35 requirements, including history and queue indexes for
Visitors, Notices, and Complaints.
For a previously initialized database, follow the documented backup,
maintenance-window, dry-run and explicit apply safeguards in this runbook.
Do not use Mongoose automatic index creation as a substitute. The isolated
renewal and transfer integration suites verify physical uniqueness,
transaction rollback, ownership, lifecycle transitions and concurrency.

## Complaint domain

Complaints link to canonical, non-archived Students; submission does not
require an active allotment. Only Admin and Warden manage complaints and
assignments. Student-visible responses are separate from confidential
internal notes. Complaint and resolution histories are retained; bounded
histories reject new entries at capacity rather than truncating prior data.
The domain supports Submitted, In Progress, Awaiting Student, Resolved,
Closed, Cancelled and Rejected states. The authenticated backend API now
enforces role-scoped access, linked non-archived Student ownership, and active
Admin/Warden assignees. Successful mutations write required Activity records
within their complaint transactions. Student, Admin, and Warden interfaces are
implemented in the frontend; other roles have no Complaint route. The Student
view never renders internal notes. Three non-unique indexes support Student
history, status queues, and assigned-handler queues. Complaint documents are
included in migration inventory and are not rewritten or deleted by housing
migration.

## Visitor management domain

`VisitorVisit` is a historical visit record linked to one canonical Student;
it does not create visitor accounts. Multiple visits per Student are allowed.
Visitor name and purpose are required, phone is optional, and government ID
numbers and document uploads are outside the approved scope. Pre-registration
requires an expected arrival; expected departure is optional and, when present,
must follow arrival. Walk-ins may omit expected arrival. No visiting hours are
hardcoded, and visitor records are not ordinarily deleted or automatically
purged.

The domain lifecycle is Pending to Checked In, Checked Out, Denied, or
Cancelled as allowed by `visitorLifecycle`; Denied and Cancelled are available
only from Pending, while Checked Out follows Checked In. Denial requires a
reason. Terminal states cannot transition again. Students can pre-register,
view their own history, and cancel their own Pending visits. Admin and Warden
can manage the queue and visit lifecycle; Security Staff is limited to
operational Pending/Checked In records and walk-in/check-in/check-out/deny
actions; Office Staff is read-only. General Staff and University Management
have no visitor access.

The walk-in host selector is the visitor-specific eligible-host lookup. It
searches by name or registration number, is bounded to 20 results, and returns
only canonical Student ID, name, registration number, and verified
accommodation labels. It does not grant Security Staff access to the general
Student collection. Registration and check-in independently revalidate the
host's active verified allotment; check-in also fences the Bed to prevent a
stale eligibility race. Queue responses select only host name and registration
number. Office Staff does not receive visitor phone numbers or actor details.
Lifecycle updates use atomic conditional transitions, and required Activity
events share the transaction so logging failures roll back the operation.
Checkout remains permitted after the host loses accommodation eligibility.

VisitorVisit has three non-unique indexes for Student history, operational
arrival queues and bounded newest-first chronology. It deliberately has no
per-Student unique constraint. These indexes are included in guarded additive
housing index preparation and startup readiness. Prepare them through the
existing guarded additive procedure before startup; startup itself does not
automatically create, replace or drop indexes. Existing VisitorVisit rows are
included in migration preservation checks.

## Notice domain indexes

Notices are stored in `notices` with Draft, Published, and Archived states.
Expiry is evaluated from `expiresAt`; expired Published notices are hidden from
ordinary readers without a scheduler or stored Expired state. Audiences are all
authenticated roles or an explicit non-empty list of institutional roles.
Titles and bodies are bounded plain text; categories are General, Academic,
Maintenance, Fees, or Emergency and priority is Normal or Important. The domain
does not include attachments, scheduled publishing, read tracking, permanent
deletion, or external notifications. Existing operational header alerts remain
unchanged.

Two non-unique indexes support management listings and audience-filtered
published listings. They are part of startup readiness and must be prepared by
the guarded additive housing migration procedure; startup does not create or
replace indexes. Notice records are included in migration inventory and
preservation checks.

## Authentication session indexes

The `AuthSession` collection is checked by startup readiness and its two
indexes are prepared through the same guarded additive procedure:
`{ sessionIdHash: 1 }` (unique) and
`{ userId: 1, revokedAt: 1, lastActivityAt: -1 }` (non-unique). Session
documents are excluded from the housing migration's business inventory and
source-state fingerprint; index preparation does not rewrite completed
housing or identity migration metadata. Ordinary server startup does not
create, replace, or drop these indexes.
