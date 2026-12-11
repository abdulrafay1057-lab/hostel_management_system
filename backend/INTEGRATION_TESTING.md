# Backend MongoDB integration tests

The integration suite uses the Node.js test runner and the project's existing
Mongoose dependency. It is separate from `npm test`, which runs mocked backend
tests and does not connect to MongoDB.

## Required isolated database

Use only the dedicated single-node replica set configured for local integration
testing:

- Host: `127.0.0.1`
- Port: `27018`
- Replica set: `hmsTestRs`
- Database: `hms_test_integration`
- URI: `mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs`

The harness rejects any other environment, host, port, database, replica-set
name, URI option, credential, or multi-host URI before connecting. It does not
load the integration URI from the repository's root `.env`. Set `MONGO_URI`
explicitly in the PowerShell process before running the integration script.
The helper validates the connection and independently checks the actual
database name, one healthy expected member, replica-set name, and writable
primary status before permitting setup writes.

Production startup additionally requires a transaction-capable writable
replica-set primary or a writable sharded deployment through mongos. It runs a
read-only transaction probe, verifies the required indexes (35 at the I.2
checkpoint: the earlier 33 plus two AuthSession indexes; 21 unique and 14
non-unique), and checks both identifier counters
against existing Payment and MaintenanceTicket IDs before listening. Startup
readiness creates, changes, or drops neither indexes nor counter documents.
Standalone MongoDB, missing/incompatible
indexes, and missing, invalid, or lagging counters block startup with an
actionable error. Resolve duplicate data before deploying unique indexes and
use the initialize-once procedure in [COUNTER_INITIALIZATION.md](./COUNTER_INITIALIZATION.md)
for counters; never repair these prerequisites automatically at startup.
The AuthSession definitions are unique `{ sessionIdHash: 1 }` and non-unique
`{ userId: 1, revokedAt: 1, lastActivityAt: -1 }`. They are additive startup
requirements; ordinary startup never creates them. The guarded preparation
procedure must be applied to each database before that database is launched
with session-backed authentication (including a separate demo database).

Do not point this suite at port `27017`, a development database, or production.
The test script must be run only when the isolated test replica set is available.

## PowerShell setup, environment restoration, and commands

Run from the repository root in a dedicated VS Code PowerShell terminal. The
commands below save the current process-level values without displaying them,
set only test values for this command, then restore the previous values even if
the test command fails. This avoids carrying the test URI into later work.

```powershell
$hmsEnvNames = @('NODE_ENV', 'MONGO_URI', 'JWT_SECRET')
$hmsPreviousEnv = @{}
foreach ($name in $hmsEnvNames) {
    $hmsPreviousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
    $env:NODE_ENV = 'test'
    $env:MONGO_URI = 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
    $env:JWT_SECRET = 'hms-integration-test-only-secret-do-not-use-outside-tests'

    npm run test:integration
}
finally {
    foreach ($name in $hmsEnvNames) {
        if ($null -eq $hmsPreviousEnv[$name]) {
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        }
        else {
            Set-Item -Path "Env:$name" -Value $hmsPreviousEnv[$name]
        }
    }
    Remove-Variable hmsPreviousEnv, hmsEnvNames -ErrorAction SilentlyContinue
}
```

If these test-only variables were originally unset and have already been set
manually in a terminal, remove them after use with:

```powershell
Remove-Item Env:NODE_ENV, Env:MONGO_URI, Env:JWT_SECRET -ErrorAction SilentlyContinue
```

Use that removal command only when those variables were not set for another
purpose. If they had prior values, restore those saved values instead.

Run the mocked backend suite separately:

```powershell
npm test
```

The real MongoDB integration suite connects and performs test-database writes.
Run it only from the dedicated terminal, while the isolated database is
available and its database writes are authorized. The command runs the
registered database-backed integration suites serially, including
authentication sessions, housing, applications, financial operations,
renewals, transfers, visitors, notices, complaints, and reporting:

```powershell
npm run test:integration
```

The targeted authentication-session integration command is
`npm run test:integration:auth-sessions`; it is also included in the complete
serial command. Its setup uses the same exact-target guards and fixture
tracking. Do not substitute another database URI.

The helper replaces `JWT_SECRET` in the test process with a fixed, clearly
test-only value after validating the explicit integration URI. It validates
`NODE_ENV` and `MONGO_URI` before importing dotenv-dependent application modules
or connecting. In any future
integration test that imports application modules, configure the environment
before requiring those modules:

```javascript
const testDatabase = require('./helpers/testDatabase')
testDatabase.configureIntegrationEnvironment()
const { app } = require('../../server')
```

The explicitly set `MONGO_URI` remains present, so dotenv's default
non-overriding behavior cannot substitute the repository `.env` URI. The
HTTP test-server helper validates and configures the test environment, connects
through the guarded helper, prepares and verifies indexes and counters, and
only then imports the Express app. It uses `app.listen(0, '127.0.0.1')`; it
never invokes the production `startServer` function or listens on a public
interface. HTTP requests use native Node `fetch`, JSON bodies, optional bearer
tokens, and a 10 second abort timeout. No HTTP testing dependency is installed.

## HTTP authentication and registration integration coverage

`auth.integration.test.js` exercises the actual login, `/api/auth/me`, auth
middleware, role middleware, and admin activity route over HTTP. It covers
successful Admin, Staff, and Student login; wrong password, unknown email,
disabled account, and missing fields; missing, malformed, tampered, and expired
tokens; linked Student identity; disabled-account invalidation after login;
database-role authorization after a JWT was issued; and Admin-only activity
access. Assertions use the API's current status and response contracts and
check that user/activity responses omit password hashes.

The existing authentication limiter allows ten attempts per IP within its
window. The authentication test makes seven login attempts. The registration
test makes ten registration/login attempts, including the concurrent pair and
the registered Student login. The tenth attempt remains within the limit.
Neither test disables, resets, or bypasses the production middleware. The
Student/Room suite makes two login attempts. Fixtures use unique emails and
registration numbers and the existing password hashing utility.

`registration.integration.test.js` uses the real HTTP routes to verify
Admin-only registration-code issuance, rejection for Staff/Students and
invalid, nonexistent, or already-linked Students, hashed code storage and
persisted expiration, successful Student registration/linking/password
hashing/code consumption, login and `/api/auth/me`, invalid/expired/reused
codes, missing fields, conflicting email, and rejected client role/Student ID
overrides. It also submits the same issued code concurrently and verifies that
only one account is linked and the code is consumed. The suite inspects actual
persisted User, RegistrationCode, and Activity documents; activity assertions
check that plaintext codes and passwords are absent.

`studentRoom.integration.test.js` uses the real Student and Room routes to
verify Admin/Staff Student CRUD access, duplicate and invalid Student input,
Student self-record/contact restrictions and email synchronization, Room
creation/listing/privacy, canonical-ID assignment and moves, full-room
rejection, Student creation with a room assignment, bed blocking/release, and
Admin-only Student deletion with Room release and linked-User disable/unlink.
It sends two genuine concurrent HTTP assignments to a one-bed room and checks
the persisted Room and both Student documents. It also checks activity records
for successful Student/Room operations. Student/Room protected-route requests
use signed test JWTs; the updated-email and deleted-Student paths exercise real
HTTP login.

Room creation returns a sanitized HTTP 400 for Mongoose input-validation
failures such as zero capacity or missing required fields. The integration
test checks those responses and verifies that no invalid Room was persisted.

## Mongoose 9 update-pipeline compatibility

Mongoose 9 requires the explicit `updatePipeline: true` query option whenever
an array-based aggregation pipeline is passed as the update argument to
`Model.findOneAndUpdate()`. Without it, Mongoose throws during query
construction before sending the update to MongoDB. The room helpers set this
option on all five pipeline operations:

- `releaseStudentFromCurrentRoom`
- `updateStudentNameInCurrentRoom`
- `claimRoomBed`
- `blockRoomBed`
- `releaseUnavailableBed`

Mocked tests previously replaced `Room.findOneAndUpdate()` with functions that
accepted any arguments, so they could verify filters, sessions, and simulated
state without exercising Mongoose's query-construction validation. The offline
regression test now checks that Mongoose accepts the option and rejects the same
pipeline when it is omitted. This does not verify MongoDB pipeline execution,
transaction rollback, or concurrency behavior. Those still require the real
isolated replica-set integration tests.

## Room occupant pipeline boundaries and literal values

MongoDB's three-argument `$slice` requires a positive count. The prior release
pipeline used the matching occupant index as the prefix slice count, which
became zero when the first or only occupant was removed. The outer matching
condition did not avoid that case because index zero is a valid match. Both
`releaseStudentFromCurrentRoom` and `updateStudentNameInCurrentRoom` now guard
the prefix slice with an inner conditional: a positive index runs the prefix
slice, while index zero contributes an empty array. The suffix slice uses the
array size as its positive count; a position at the array length safely yields
an empty suffix. This preserves order and removes or replaces only the first
matching occurrence, including when occupant names are duplicated. Room
occupancy is decremented once on release, unavailable beds are left unchanged,
and the existing status recalculation, atomic update, session, and activity
write remain in place.

Names used as aggregation expression operands are wrapped in `$literal`:
`student.name` for release lookup and room assignment, and `previousName` for
the rename lookup. The replacement name was already literalized. Ordinary
query-filter values remain normal query values. This keeps names beginning
with `$` as text rather than interpreting them as field paths.

Mocked backend tests inspect the pipeline structure and use a small offline
expression evaluator for only the relevant `$let`, `$cond`, `$slice`, and
array operations. They cover first, last, middle, and only-occupant boundaries,
duplicate names, prefix/suffix positions and counts, dollar-prefixed values,
session propagation, and release activity. These checks do not execute the
pipeline on MongoDB. The real Student/Room HTTP integration suite adds cases
for blocked-bed preservation during first-occupant release, last/middle and
duplicate-name moves, and a dollar-prefixed Student through assignment,
rename, reassignment, and deletion. Existing tests continue to cover moving
the only occupant, rollback when the destination is full, and deletion of a
linked Student with User disablement/unlinking. Because these are database
integration cases, they must be run against the approved replica set before
claiming actual MongoDB expression or transaction behavior is verified.

The previous complete integration execution reported 27 tests. These two new
nested Student/Room regression cases raise the expected complete-suite count to
29 when all tests run and none are skipped. To run only the real Student/Room
file, use the dedicated PowerShell environment-restoration pattern above and
replace the node invocation with:

```powershell
node --test --test-concurrency=1 backend/tests/integration/studentRoom.integration.test.js
```

For a failing move or deletion, enable the existing opt-in diagnostics by
setting `HMS_ROOM_RELEASE_DIAGNOSTICS` to `1` for that command and restoring
its prior process value afterward as shown in the diagnostics section. The
diagnostic mode remains disabled by default.

## Index and counter preparation

The integration helper explicitly prepares and verifies these unique indexes
in the verified test database only:

- `User.email` (unique)
- `User.studentId` (sparse, unique)
- `RegistrationCode.codeHash` (unique)
- `Student.email` (unique)
- `Student.registrationNumber` (unique)
- `Hostel.code` (unique)
- `Room.number` (unique)
- `{ hostelId: 1, number: 1 }` (Room compound unique; the global Room.number index remains required)
- `{ roomId: 1, label: 1 }` (Bed compound unique)
- `Allotment.studentId` (unique for active records only)
- `Allotment.bedId` (unique for active records with an ObjectId bed reference)
- `Payment.transactionId` (unique)
- `MaintenanceTicket.ticketId` (unique)
- `RenewalRequest.studentId` (unique while `status` is `Pending`)
- `TransferRequest.studentId` (unique while `status` is `Pending`)

It does not drop or replace indexes. An incompatible same-key index causes a
safe failure. Unique-index creation fails if duplicate test data conflicts;
the helper does not remove that data automatically.
The two request indexes are persistent setup and use the same guarded,
additive `prepareRequiredIndexes` path as the other test indexes. That helper
checks the exact approved integration database and topology before creating a
missing index; it does not weaken application startup readiness.

The counter helper follows [COUNTER_INITIALIZATION.md](./COUNTER_INITIALIZATION.md).
It calculates the required starting sequence from the highest existing valid
numeric `TX-` and `MR-` suffixes, initializes only missing `payment` and
`maintenance` counter documents using insert-only `$setOnInsert`, and verifies
existing counters without lowering or replacing them. Checkout damage tickets
continue to share the maintenance counter. Counter preparation runs only when
an integration test explicitly calls the helper after topology verification.

Index and counter setup are persistent changes to the disposable test database.
Indexes and counter documents remain between test runs; preparation does not
drop indexes or reset/reinitialize an existing counter. The counter integration
test intentionally calls the approved allocator once for payment and once for
maintenance on each run, then verifies that another preparation preserves the
advanced sequences. Therefore the next IDs advance and gaps are expected. Never
reset a counter after allocation has begun: doing so can reuse an identifier.
Missing or invalid counters are blockers to resolve through the approved
deployment procedure, never by bypassing the allocator or counting records.
These writes are not run by importing the helper. Tests that invoke them remain
separate from syntax and pure configuration-guard checks.

The database suite also invokes the production read-only readiness checks
against this isolated replica set. It verifies the transaction probe, all
fifteen compatible indexes, and current counter state without modifying
existing counter sequences. Real readiness verification remains database-
dependent and is run only as part of the manually authorized integration suite.
This adds one case to the previously reported 67-case serial suite; the next
full run is expected to register 68 cases.

## Fixture ownership and cleanup

Fixtures receive unique test identifiers. The fixture manager records each
created document's model and `_id`; cleanup deletes only those exact tracked
IDs. The HTTP tests also track their Student and User fixtures this way; their
temporary account disable/role-change operations target only those owned IDs.
The registration test tracks API-created RegistrationCode, User, and Activity
documents using its test-owned Student/User IDs. Cleanup removes only those
tracked records. It does not call `dropDatabase`, drop
collections, or issue unrestricted `deleteMany` operations. The HTTP helper
closes its ephemeral server, cleans tracked fixtures, and closes the guarded
database connection on success or failure. Indexes and initialized counters
are infrastructure and intentionally retained between runs; allocated counter
sequences are never reset. After cleanup, authentication and registration HTTP
fixtures leave no account or activity records; setup indexes/counters remain
as described above. The HTTP helper also ensures the Activity collection exists
before registration transactions begin; the collection can remain empty. The
registration fixtures and their related Activity records are removed by exact
tracked IDs after each run, including on test failure.

The transaction smoke test writes a uniquely identified Activity fixture inside
a real MongoDB transaction, checks a committed record, then deliberately aborts
a second transaction and checks that its record is absent. Do not execute this
or the index/counter tests until authorized; they write only to the guarded test
database.

## Time limits

The integration connection uses a 30 second server-selection timeout, a 5
second connection timeout, and a 30 second socket inactivity timeout. The
infrastructure database tests have 120 second Node test timeouts. The HTTP
authentication/registration suites allow 180/240 seconds respectively; the
Student/Room suite allows 360 seconds overall and 45 seconds per case. Each
individual HTTP request has a 10 second abort timeout. These test-harness limits
allow connection, replica-set checks, transactions, fixture cleanup, and
disconnect; they do not change production database timeouts. A timeout is
reported by `node:test` as a failed test; tests are not skipped on timeout. The
runner executes integration test files serially.

## Mocked versus real tests

`npm test` exercises controllers, middleware, and session flows with mocks. It
does not provide evidence of MongoDB transaction isolation, physical index
enforcement, or real counter persistence. `npm run test:integration` uses the
actual MongoDB replica set to test topology, transaction commit/rollback,
index preparation, safe counter initialization, HTTP authentication, Student
registration/account linking, Student/Room management, and check-in/check-out
workflows against the real
Express application. The Student/Room suite verifies persisted rollback after
a failed reassignment (the previous Room release is rolled back) and failed
Student creation with a requested Room (the inserted Student is rolled back).
Check-in/check-out coverage and its limitations are described below. These
database integration tests do not run from `npm test`.

## Check-in and check-out integration coverage

`checkIn.integration.test.js` uses the real HTTP endpoints:

- `GET /api/checkin` returns up to 50 recent records. Admin and Staff can read
  the global history; Student history is filtered by the authenticated user's
  linked Student ID, regardless of query parameters.
- `POST /api/checkin/in` is Admin/Staff only and accepts `studentId`, `date`,
  `idDocument`, `roomNumber`, and `bed`; `notes` is optional. Success returns
  HTTP 201 with the persisted `checkin` record. `studentId` must be a string
  containing a valid 24-character MongoDB ObjectId, and `date` must be a real
  calendar date in the exact `YYYY-MM-DD` format. Valid date text is persisted
  without timezone conversion; past and future dates are not restricted.
- `POST /api/checkin/out` is Admin/Staff only and accepts `studentId`, `date`,
  and the Boolean literal `keysReturned: true`; `condition` and `notes` are
  optional. Student ID and date use the same validation contract as check-in.
  Success returns HTTP 201 with the persisted `checkout` record.

The suite covers unauthenticated and Student mutation denials, Admin/Staff
mutations, own-history isolation, required and invalid inputs, nonexistent
Students/Rooms, full and fully unavailable Rooms, repeat check-in occupancy,
Room moves and rollback on a full destination, ordinary checkout, repeated
checkout rejection, ordered occupant release, blocked-bed preservation,
damage checkout, and concurrent requests for the last bed. Validation cases
cover absent, malformed, and non-string Student IDs; malformed, impossible,
and non-string dates; and checkout key values that are not the Boolean `true`.
Invalid values are rejected with HTTP 400 before a transaction begins, while a
valid but nonexistent Student ObjectId retains the HTTP 404 response. Calendar
validation includes real leap-day requests (including 2000-02-29) and rejects
the invalid century date 1900-02-29. The exact damage condition is
`Damage to report`. It creates one High-priority Open maintenance ticket using
the existing atomic `maintenance` counter. The test calculates the expected
next `MR-` ID from the current sequence, asserts exactly one maintenance
increment, and verifies the payment counter is unchanged. It never resets or
cleans up either counter.

The suite ensures the `CheckInRecord` collection through the guarded
`ensureTestCollection` helper before transaction-backed endpoint calls.
Students and Rooms are created through the fixture manager with unique values.
After each HTTP request, records and tickets linked to exact test-owned Student
IDs and Activity documents linked to exact test actor IDs are tracked by
document `_id`. Cleanup uses only those tracked IDs. Counter documents and
indexes remain persistent infrastructure; no broad delete, collection drop,
or database drop is used.

Malformed IDs, invalid dates, and checkout values other than Boolean `true`
are now validated before transaction startup. Integration assertions verify
that these rejections leave Student, Room, history, Activity, maintenance
ticket, and identifier-counter state unchanged. The mocked controller tests
also assert that invalid payloads do not start a transaction or query the
Student model. These input rejections are not transaction-rollback tests: no
write is attempted for them. Transaction rollback remains covered separately
for a failed full-room move. The test does not inject a failure after a damage
ticket and counter increment have both occurred, since that would require
fault injection or unsafe counter/index manipulation. Successful ticket,
history, Activity, and counter changes are checked, but rollback specifically
after that point remains unverified. Unexpected database/transaction errors
continue to use the sanitized generic HTTP 500 response; they are not globally
reclassified as client errors.

The previous complete integration execution reported 37 Node test cases.
This suite adds one parent test and eight nested cases, and the Maintenance
suite adds one parent test and four nested cases, so the expected full suite
count is 51 when all tests run and none are skipped. Run the serial,
registered suite using the PowerShell environment-restoration instructions
above:

```powershell
npm run test:integration
```

The script retains `--test-concurrency=1` and all prior integration files. In
this task only syntax, mocked tests, and offline guards are run; database tests
require a separate explicit execution approval.

The prior integration run reported a Mongoose deprecation warning that
`new: true` should eventually become `returnDocument: 'after'`. This is a
known production-code quality issue and is not changed by the integration
testing work.

## Payment and identifier allocation integration coverage

`payment.integration.test.js` uses the actual HTTP routes:

- `GET /api/payments` is available to Admin, Staff, and Student. Admin and
  Staff receive the global list. A linked Student is queried exclusively by
  the authenticated `req.user.studentId`; query-string Student IDs and
  registration numbers do not change that filter. An unlinked Student gets an
  empty list.
- `POST /api/payments` is Admin/Staff only. Its existing input fields are
  `student`, `reg`, `description`, `amount`, and `date`; `status` is optional
  and defaults to `Upcoming`. The Student document is looked up by `reg`, and
  its canonical name, registration number, and `_id` are stored. The endpoint
  rejects any client-supplied `transactionId`; accepted IDs come from the
  atomic `payment` counter and use `TX-` plus `1042 + sequence`.
- `PATCH /api/payments/:id` is Admin/Staff only and accepts status values
  `Paid`, `Overdue`, or `Upcoming`. The controller updates only `status`, with
  Mongoose validators enabled. No additional transition policy is imposed.

The JSON API amount contract requires a primitive JSON number that is finite
and greater than or equal to zero. Booleans, strings (including numeric,
scientific-notation, hexadecimal, empty, and whitespace-only strings), null,
arrays, objects, negative values, and non-finite values are rejected. Numeric
zero, positive integers, and finite decimals are accepted. The frontend already
sends a JSON number. The Payment schema's Number/minimum/finite validation
remains defense in depth; the controller does not coerce client values with
`Number(...)`.

Payment dates must be valid `YYYY-MM-DD` calendar dates. Validation uses the
shared date-only validator, including leap-year rules, without timezone
conversion or past/future restrictions. Supported statuses are `Paid`,
`Overdue`, and `Upcoming`; omitted status defaults to `Upcoming`. Required
string fields are type-checked and must be nonblank before registration-number
lookup. The Student is still resolved by the trimmed registration number, and
the stored Student name, registration number, and canonical `_id` come from
that database record. Client Student identity fields cannot override it.

The creation order is authorization, deterministic input validation, Student
lookup, atomic server-side identifier allocation, Payment insert, best-effort
Activity logging, and response. Required-field, amount, date, status,
client-supplied transaction ID, and unknown-Student rejections do not allocate
IDs or create Payment/Activity records. Identifier allocation remains
nontransactional with Payment creation: unexpected failures after allocation
can leave a permanent sequence gap; identifiers are intentionally not gapless.

The tests check Admin and Staff status updates, invalid and nonexistent
targets, protected-field attempts, and the invariant that `transactionId`,
Student linkage, amount, date, registration number, name, and description do
not change through the status endpoint. Malformed Payment ObjectIds return
HTTP 400 before `findByIdAndUpdate`; a valid but nonexistent Payment ID returns
404. Student privacy tests use two independently linked Student accounts,
request query overrides, and a legacy Payment without `studentId`. Admin and
Staff can see that legacy record; Student queries exclude it, so older
unlinked payments are not visible in Student self-service.

Five concurrent Admin/Staff payment requests use distinct test-owned Students.
The test verifies five unique, consecutive `TX-` suffixes without assuming
response order, exact persisted IDs, one record per successful request, a
five-step payment counter increase, and an unchanged maintenance counter. A
separate case reruns guarded counter preparation, checks both advanced values
remain unchanged, and verifies the next Payment continues from the saved
payment sequence. The unique-index case attempts one direct duplicate insert
using an existing test-owned transaction ID; it expects MongoDB duplicate
key code 11000 and verifies the original Payment remains unchanged. It does
not drop or alter the index.

The Payment controller does not use a MongoDB transaction. Counter allocation
and Payment insertion are separate writes, so an unexpected failure after
allocation can leave a permanent identifier gap. Activity logging is awaited
after Payment insertion, but the shared logger is best-effort without a
session. A Payment may therefore persist without its Activity entry. The real
suite verifies successful Activity metadata and no Activity for deterministic
rejections; it does not inject database failures or claim transactional
rollback. Mocked controller tests cover unexpected lookup/persistence failures
and sanitized HTTP 500 responses. Counter-unavailable errors retain HTTP 503.
No counter documents are corrupted or removed to exercise that behavior.

The payment integration file retains eight nested test categories (one parent
test); the complete serial suite is expected to report 51 Node test cases with
none skipped. Existing HTTP cases cover Admin/Staff create and read, role and
authentication denials, canonical Student linkage, strict amount types,
zero/integer/decimal values, calendar dates and leap years, statuses, invalid
input side effects, status updates, Student privacy, concurrent identifiers,
counter preservation, and the unique transaction-ID index. No database
dependent tests are run during offline-only verification.

Historical Payment milestone projection (before the Maintenance suite was
added): its verified starting baseline was `payment.sequence = 42` and
`maintenance.sequence = 14`. The Payment suite allocates 11 payment IDs;
the database counter suite adds one more payment and one maintenance ID, and
the check-out damage case adds one maintenance ID. Re-running the previously
approved full suite therefore adds 12 payment and 2 maintenance allocations.
The original Maintenance suite projection added 10 maintenance sequence advances: four successful
initial requests, two invalid requests rejected by Mongoose after identifier
allocation, one additional Student request for the resolved-cancellation case,
and three concurrent requests. Its missing-field and protected Student-field
rejections allocate no IDs. The complete serial suite is therefore projected
to advance payment by 12 and maintenance by 12, ending at sequences 54 and 26
from the stated baseline if no other writes allocate IDs. Running only the new
Maintenance integration file adds no payment IDs and ten maintenance IDs. The
suite count is 51 total: 46 previously approved cases plus the Maintenance
parent and four nested cases. These values are projections, not values read by
the offline checks. Counter values persist, must never be reset, and every
repeated full-suite run advances from its actual starting sequence.

Fixtures use unique Student, User, and Payment values. API-created Payments
are tracked by exact `_id` under the test-owned Student IDs, and Activity
records are tracked by exact `_id` under the test actor IDs. The legacy and
duplicate-index cases use the guarded fixture manager, which tracks a direct
insert only if it succeeds. Cleanup deletes only those recorded IDs in the
shared `finally` cleanup. Counter documents and indexes are never tracked for
cleanup, reset, replaced, or removed. The registered command remains serial
and is run only using the approved dedicated PowerShell test environment:

```powershell
npm run test:integration
```

## Maintenance request lifecycle integration coverage

`maintenance.integration.test.js` uses the actual authenticated HTTP routes:

- `GET /api/maintenance` and `POST /api/maintenance` require authentication
  and allow Admin, Staff, and Student roles. Admin and Staff read the global
  list; a linked Student sees only tickets matching the authenticated user's
  Student ID, while an unlinked Student receives an empty list.
- `POST /api/maintenance` requires primitive, nonblank string `room` and
  `issue` values. Optional `notes` must be a string. An omitted `date` defaults
  to the current UTC calendar date; a supplied date must be a valid
  `YYYY-MM-DD` calendar date. No Room lookup or minimum issue length is
  required by the API. Admin and Staff may supply `High`, `Medium`, or `Low`
  priority; omitted priority defaults to `Medium`. The initial status is always
  `Open`. Student requests must omit `priority` and `status`, and their
  ownership comes from the authenticated User's linked Student ID, not
  client-supplied identity fields. Each accepted request receives an `MR-` ID
  from the shared maintenance counter and records `maintenance.create`
  activity.
- Deterministically invalid creation fields are rejected with HTTP 400 before
  Student lookup, ID allocation, ticket persistence, or Activity logging.
  Students without a linked Student ID, or whose linked Student no longer
  exists, receive 403. Identifier-counter unavailability returns 503. An
  unexpected lookup, allocation, duplicate generated ticket ID, persistence,
  or other internal failure returns a sanitized HTTP 500 response.
- `PUT /api/maintenance/:id` is Admin/Staff only. A malformed MongoDB ObjectId
  returns 400 before a database query; a valid but absent ID returns 404.
  Supplied `room`, `issue`, `priority`, `status`, and `notes` fields are
  validated and updated as a partial update. Invalid fields return 400, while
  unexpected persistence failures return a sanitized 500. Protected fields
  such as ticket ID, Student ownership, and request date are not mutable. `PATCH
  /api/maintenance/:id/cancel` is Student-only and atomically changes only the
  authenticated Student's `Open` ticket to `Cancelled`; the cancellation
  Activity write participates in that transaction. Cross-owner, unlinked,
  and non-Open cancellation targets return not found.

The suite has four nested cases: create/validation/defaults, authentication and
ownership privacy, Admin/Staff update and Student cancellation lifecycle, and
three bounded concurrent creations. It checks persisted records and Activity
metadata, per-Student list contents despite query overrides, server-generated
unique IDs, maintenance counter advancement, and an unchanged Payment counter.
It also confirms denied requests do not create unauthorized Activity records.
Student, User, Room, MaintenanceTicket, and Activity fixtures are tracked by
their exact MongoDB document IDs. API-created tickets are discovered using the
unique test Room value and linked Student IDs; Activity records are tracked by
the test actor IDs. The shared `finally` cleanup removes only those tracked
fixtures. Counter documents and indexes remain persistent and are never
reset, replaced, or deleted.

The maintenance suite is appended to the serial `test:integration` command.
From the verified baseline of payment 54 and maintenance 26, running only this
Maintenance integration file is projected to leave payment at 54 and advance
maintenance by 8 to 34. Those advances comprise four successful initial
requests, one additional Student-owned request used for the resolved-request
cancellation case, and three concurrent successful creations. Invalid
requests are rejected before allocation and therefore do not advance either
counter. Re-running the entire serial suite is projected to advance payment by
12 and maintenance by 10, ending at 66 and 36 respectively, assuming no other
process allocates IDs during the run. These are projections from the reported
starting counters, not values read by offline checks. The actual counters must
be read before each run; never reset them. Checkout damage tickets use the
same `maintenance` counter and `MR-` series, with allocation inside the
checkout transaction. Maintenance HTTP creation uses that allocator but is
not itself a multi-document transaction.

Creation is intentionally not transactional across identifier allocation,
ticket persistence, and Activity logging. A persistence failure after an
allocation can leave a permanent sequence gap; identifiers are not gapless.
The existing Activity logger is best-effort for create and update, so a ticket
may persist even if Activity storage fails. Cancellation is transactional and
requires its Activity write; failures abort the ticket change. The suite checks
successful paths and deterministic validation side effects but does not inject
unexpected database failures or prove rollback under those failures. The
mocked tests exercise the sanitized error classifications without connecting
to MongoDB.

## Opt-in Student/Room operation diagnostics

The Student/Room integration test has an opt-in, test-only diagnostic wrapper
for the room-move and Admin-delete HTTP requests. It is disabled unless
`HMS_ROOM_RELEASE_DIAGNOSTICS` is exactly `1`. When enabled, it temporarily
wraps the relevant Mongoose operations in the test process and restores every
wrapper in `finally`. It records only the operation, error name/code/codeName,
a sanitized and length-limited message, and a backend source location. It does
not change route responses, query arguments, transaction behavior, or database
operations, and it does not print credentials, tokens, passwords, registration
codes, request bodies, or database URIs. Diagnostic details appear only in a
failed move/delete assertion. The helper is scoped to those two requests.

Run this only from the dedicated VS Code PowerShell terminal using the same
approved isolated test database setup above. The snippet saves and restores
process-level values, does not display them, and runs only the Student/Room
integration file; it is a database-writing integration test and is not run by
`npm test`.

```powershell
$hmsDiagnosticEnvNames = @('NODE_ENV', 'MONGO_URI', 'JWT_SECRET', 'HMS_ROOM_RELEASE_DIAGNOSTICS')
$hmsDiagnosticPreviousEnv = @{}
foreach ($name in $hmsDiagnosticEnvNames) {
    $hmsDiagnosticPreviousEnv[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

try {
    $env:NODE_ENV = 'test'
    $env:MONGO_URI = 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
    $env:JWT_SECRET = 'hms-integration-test-only-secret-do-not-use-outside-tests'
    $env:HMS_ROOM_RELEASE_DIAGNOSTICS = '1'

    node --test --test-concurrency=1 --test-name-pattern='real HTTP Student management, self-service, room allocation, and deletion integrity' backend/tests/integration/studentRoom.integration.test.js
}
finally {
    foreach ($name in $hmsDiagnosticEnvNames) {
        if ($null -eq $hmsDiagnosticPreviousEnv[$name]) {
            Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue
        }
        else {
            Set-Item -Path "Env:$name" -Value $hmsDiagnosticPreviousEnv[$name]
        }
    }
    Remove-Variable hmsDiagnosticPreviousEnv, hmsDiagnosticEnvNames -ErrorAction SilentlyContinue
}
```

The helper also has an offline `node:test` check for diagnostic capture and
redaction. That check intentionally invokes Mongoose query casting only; it
does not execute a query or connect to MongoDB. Real move and deletion failures
still require the isolated replica-set command above to confirm their runtime
exception.

## VS Code and Codex sandbox note

The MongoDB process may be available to VS Code PowerShell but unreachable from
a restricted Codex sandbox. If the topology check or integration command cannot
reach `127.0.0.1:27018` in the sandbox, treat that as a connectivity limitation
and a failed test attempt, not as a pass. Do not change MongoDB binding,
firewall rules, or replica-set security to bypass the restriction. Run the
authorized integration command from the dedicated VS Code PowerShell terminal
in the environment where the isolated test replica set is already reachable,
then report the exact command and result. Never substitute a development or
production URI.

## Account administration and role permission integration coverage

`accounts.integration.test.js` uses the existing guarded database and HTTP
server helpers. It has five nested cases under one parent test. It creates
unique test-owned Admin, Staff, and Student identities; tracks fixtures and
API-created User and Activity documents by exact `_id`; and relies on shared
`finally` cleanup. It does not remove indexes or either identifier counter.
Account operations do not allocate Payment or Maintenance identifiers.

The actual account API contract is:

- `POST /api/accounts/staff` requires authentication and the current database
  role `admin`. It accepts `name`, `email`, and `password`; name and email must
  be strings, name is trimmed, email is trimmed and lowercased, and email must
  match the controller's format check. Password must be a primitive string
  containing 15 to 128 Unicode code points. Supplied `role` or `studentId` properties return 400. Other
  fields such as `_id`, `isActive`, `passwordHash`, and timestamps are not
  copied into the new document. The server assigns role `staff` and active
  status. Duplicate email returns 409, including a MongoDB duplicate-key race.
  Success returns 201 `{ success, data }`, where `data` contains only `_id`,
  `name`, `email`, `role`, `isActive`, and `createdAt`.
- `GET /api/accounts/staff` is Admin-only. It returns only `staff` role
  accounts, sorted by name and `_id`; both active and disabled Staff appear
  with their actual status. Selected fields exclude password hashes and other
  authentication secrets.
- `PATCH /api/accounts/staff/:id/disable` is Admin-only. A malformed ID
  returns 400; a valid missing ID, Admin target, or Student target returns
  404; an attempt to disable the current account returns 400. A Staff target
  returns 200 and remains stored with `isActive: false`. The controller sets
  only `isActive`; Mongoose timestamps may also advance `updatedAt`. Repeated
  disable requests currently return 200 and create another
  `staff_account.disable` Activity event. This test documents existing
  behavior without adding a repeated-disable policy. The operation does not
  delete the account or alter its identity, role, password hash, or linked data.

Creation Activity uses action `staff_account.create`, resource type `user`,
and the created User ID. Disable Activity uses `staff_account.disable` with the
target User ID. Both operations are nontransactional; `logActivity` is
best-effort, so an account operation may succeed when Activity persistence
fails. The tests verify successful metadata and ensure responses and Activity
data contain no plaintext password, password hash, JWT, or registration code.
The newly created Staff account logs in through the existing rate-limited
endpoint. The test keeps login attempts under the configured limit and does
not disable or bypass the limiter. It confirms disabling rejects both a fresh
login and a previously issued token on the next authenticated request.

The suite also checks 401 for unauthenticated account requests and 403 for
Staff and Student account administration, Activity access, and Student
deletion. Admin Student deletion is exercised using a test-owned unassigned
Student and linked User. Staff retains access to the operational Room list,
while Student is denied Room creation. Student registration remains covered
by the separate registration-code suite. Frontend source inspection found
`router.ts` allows `/accounts`, `/activity`, and `/reports` only for Admin;
`App.tsx` redirects forbidden direct hash routes; `Layout.tsx` shows those nav
items only for Admin; and `AccountManagement.tsx` provides staff creation and
disabling without role selection. There is no backend Reports route, so Reports
is frontend-only and Admin-guarded. This is source inspection, not browser
verification.

Before the Activity rollback suite was added, the registered serial integration
suite was projected to contain 57 Node test cases (the previous 51 plus the
Accounts parent and five nested cases), with none skipped. From the then-
verified starting counters payment 66 and maintenance 36, running only
Accounts should leave both unchanged. Re-running those approved suites was
projected to allocate 12 Payment IDs and 10 Maintenance IDs, ending at payment
78 and maintenance 46 if no other process allocates IDs during the run. This
follows the existing Payment, database-counter, checkout-damage, and
Maintenance test allocations; Accounts adds zero to both counters. These were
projections, not measurements from offline checks.
Counters persist and must not be reset. The account HTTP integration suite is
database-writing and is not run by `npm test`.

## Activity rollback and database integrity integration coverage

`activityRollback.integration.test.js` is the final serial suite entry. It uses
the same guarded replica-set connection and HTTP server fixture helpers as the
other real integration suites. It adds one parent test and nine nested cases;
the complete registered suite is therefore projected at 67 Node test cases
(57 before this suite plus the parent and nine child cases). The suite is
database-writing and must only be run with the approved isolated test URI.

The activity API contract is checked through real HTTP requests:

- `GET /api/activity` requires authentication and the current Admin role.
  Unauthenticated callers receive 401; Staff and Students receive 403.
- Results are newest first and capped at 100 even when a larger limit is
  requested. The test checks the actual 100-record boundary.
- Returned fields are limited to the activity text/tone, actor metadata,
  action/resource metadata, identifier, and timestamp. A legacy text-only
  Activity document is also verified to remain readable without fabricated
  metadata.

The suite verifies transactional behavior with real MongoDB writes and
transactions, while inducing a controlled application-level failure at the
operation boundary. It temporarily wraps a Mongoose model method, checks the
actual intermediate writes through the same transaction session, then throws
so the controller's transaction aborts. Wrappers are restored with `finally`.
The scenarios are:

- Registration: the registration code is consumed and the User is inserted
  before the required `account.register` Activity call fails. The test verifies
  that both writes and the Activity roll back, then redeems the same code
  successfully.
- Student self-service email change: both Student and linked User show the new
  email in-session before `student.contact.update` fails; both persisted
  documents must return to their previous state.
- Checkout: Room release, Student room unlinking, and the required release
  Activity are visible before the checkout-history insert is intercepted. The
  abort must restore Room, Student, history, and activity state; a normal
  checkout is then committed.
- Damage checkout: the Room release, Student update, checkout record,
  maintenance counter increment, generated MaintenanceTicket, and earlier
  Activity are observed in-session before `maintenance.create_from_checkout`
  fails. The abort must remove the ticket/history/activity and restore both
  Room/Student state and the counter.
- Maintenance cancellation: status is `Cancelled` in-session before its
  required Activity write fails; the persisted status remains Open until a
  successful retry.
- Student deletion: Room release, linked User disable/unlink, Student deletion,
  and the release Activity are observed before required `student.delete`
  Activity fails. All changes must roll back together.

These injected failures verify application transaction/session behavior and
rollback on a controlled thrown error. They are not simulations of MongoDB
primary failover, network interruption, write concern failure, or an actual
storage-engine failure. The real replica-set run remains necessary to establish
runtime transaction behavior. Nontransactional Payment, Maintenance, code
issuance, and Staff creation are separately tested with best-effort Activity
failure: the main operation remains persisted while its Activity is absent,
matching the current nontransactional logging convention. This is not an
outbox guarantee; an Activity write failure can leave an operation without a
log entry.

Unique-index coverage is distributed across the integration suite. This new
suite directly verifies duplicate User email, duplicate User studentId,
duplicate RegistrationCode hash, duplicate Maintenance ticket ID, and the
sparse User.studentId behavior (multiple unlinked accounts). Earlier real
tests cover Student email and registration-number indexes, Room number, and
Payment transaction ID. Indexes are verified/prepared by the guarded helper;
the suite does not drop, replace, or rebuild an existing index. Indexes and
counter documents persist between runs.

Fixture cleanup remains in the shared `finally` path and deletes only exact
IDs tracked by the fixture manager. API-created documents are tracked by
test-owned actor, Student, email, or Room identifiers; direct raw legacy and
bounded-history Activity fixtures are tracked by their exact `_id`. A test
failure still reaches cleanup. Neither cleanup nor test execution resets the
Payment or Maintenance counter.

Starting from the previously reported counters Payment 78 and Maintenance 46,
one run of only `activityRollback.integration.test.js` is expected to commit
one Payment allocation and one Maintenance allocation, ending at 79 and 47.
The damage-checkout allocation is inside an intentionally aborted transaction
and must not advance the persisted Maintenance sequence. A complete serial run
of all approved suites is projected to end at Payment 91 and Maintenance 57:
the earlier suites contribute 12 and 10 allocations from that baseline, and
this suite contributes one committed allocation to each. These values are
projections only; concurrent external allocation or a partial run changes the
result. Never reset or decrement either sequence. Checkout damage tickets
continue to share the Maintenance counter.

The latest integration suite is appended after Activity rollback in `test:integration`;
`--test-concurrency=1` is retained so the test files execute serially. `npm
test` continues to run only the mocked backend suite and does not execute this
database-dependent file. Before running `npm run test:integration`, use the
environment preservation/restoration steps described above in a dedicated
PowerShell terminal. Run the complete guarded command from VS Code PowerShell
where the approved local replica set is reachable. A sandbox connectivity
failure is a failed attempt, not a pass, and does not justify changing MongoDB
binding or using another database URI.

## Task 5.2B.3.8.4: Activity rollback failure follow-up

The initial real execution of the Activity rollback suite reported 63/67
passing, including three failing nested tests and their parent. The user
independently verified cleanup after that run: all eight business collections
were empty, with Payment counter 91 and Maintenance counter 57. This was a
runtime result, distinct from the earlier offline-only counter projections.

The Activity failure in the nontransactional best-effort test was a confirmed
test defect (HMS-023). The test previously counted all four action names for
the suite's shared Admin actor and expected zero. An earlier successful
registration-code issuance in the same suite legitimately creates
`registration_code.create` for that Admin. The corrected test records the
resource identity passed to each intercepted Activity call and asserts absence
using actor, action, resource type, and that exact resource ID. Production uses
Payment `_id` for `payment.create`, MaintenanceTicket `_id` for
`maintenance.create`, the Student `_id` for `registration_code.create`, and
Staff User `_id` for `staff_account.create`; registration-code issuance does
not use the RegistrationCode document ID as its Activity resource ID. The test
also separately asserts each wrapper match, controlled failure, successful
business response, persisted business record, and unchanged counter.

The Damage Checkout and Student deletion pre-failure observation failures
(HMS-024 and HMS-025) remain provisional test-investigation items, not confirmed
production defects. The test wrappers now capture test-local diagnostic state
for invocation, exact action/resource/actor match, extracted and active
transaction session, last completed in-session observation phase, completed
mutation observations, controlled failure injection, wrapper restoration, and
safe HTTP status. In-wrapper assertion errors are captured with the existing
diagnostic redactor before they are rethrown into the real transaction path.
For deletion, the User link is reported only as `absent`, `null`, `string`, or
`object-id-or-other`; the test still expects the `$unset` field to be absent.
No complete User, Student, Room, Activity, or authentication document is
included in diagnostic output.

Post-abort persisted-state reads now occur before the test asserts that its
pre-failure observation completed. This keeps rollback state observable even
when an in-session assertion failed, while retaining the required checkpoint:
the test does not count rollback as verified unless all intended in-session
mutations were observed and the controlled failure was injected. The existing
actual transaction session, sequential reads, post-abort state/counter checks,
and `finally` wrapper restoration remain in place. The exact cause of either
HMS-024 or HMS-025 can only be established by rerunning the corrected suite and
reviewing its safe test diagnostics; no production behavior should be inferred
from the prior false observation booleans.

The independently verified post-run baseline is Payment 91 and Maintenance
57. The corrected suite's only intended committed identifier allocations are
one Payment and one Maintenance ID from the successful nontransactional
creation requests. Damage Checkout allocation occurs inside a transaction
that the test intentionally aborts, so it must not be committed. Assuming all
previously approved suites again add 12 Payment and 10 Maintenance IDs, a full
serial run from the current baseline is projected to end at Payment 104 and
Maintenance 68. Running only the corrected final suite is projected at 92 and
58. These remain projections until the next independent database inventory;
do not reset counters to match them.

## Task 5.2B.3.8.7: Activity wrapper receiver correction

The next real integration execution reported 64/67 passing, with HMS-023
resolved and the Damage Checkout and Student deletion checkpoint tests still
failing. The independently verified test database was empty after cleanup;
the counters were Payment 104 and Maintenance 68.

HMS-024 and HMS-025 were confirmed as test defects, not production defects.
Both tests install an Activity.create wrapper and encounter an earlier
`room.student_release` Activity before their intended checkpoint event. The
wrapper helper invokes its callback with `wrapper.call(this, original, args)`,
where `this` is the Activity model. The two failing callbacks were arrow
functions, so they retained lexical `this` instead of receiving that model.
Their unmatched branch called `original.apply(this, args)`, causing Mongoose's
Model.create context check to reject the call. `logActivity` rethrows required
transactional Activity errors, and the controller returns a sanitized HTTP
500 before the intended failure point. The persisted Room state was restored,
but that alone did not prove that either test reached its intended rollback
checkpoint.

Only the Damage Checkout and Student deletion callbacks were changed to normal
async functions, preserving their predicates, transactions, observations, and
intentional failure behavior. Their diagnostics now record each Activity
invocation's safe action and resource type, predicate match, presence of a
session option, whether forwarding was attempted, and whether forwarding
resolved or rejected. Rejections capture only sanitized error details. Both
tests assert that the unmatched `room.student_release` call forwards and
resolves before the target checkpoint, while retaining all existing
pre-failure and post-abort assertions. Wrapper restoration remains in
`finally`.

Review also found four other `original.apply(this, args)` forwarding branches
inside arrow callbacks in this suite: registration rollback, Student email
rollback, Maintenance cancellation, and the nontransactional best-effort
Activity test. Their current request paths invoke only the target Activity
event, so those unmatched branches are not used by the reviewed scenarios.
They retain a latent receiver-binding risk if a new preceding Activity call is
added. They were left unchanged because this correction authorizes only the
two confirmed failure callbacks; any broader cleanup requires separate
approval.

No production defect was identified. Real integration execution is still
required to verify the corrected checkpoints and transactions against the
approved replica set. The registered suite remains 67 test cases. From the
verified baseline Payment 104 and Maintenance 68, this final suite alone is
projected to add one committed allocation to each counter, ending at 105 and
69. A full serial run is projected at Payment 117 and Maintenance 79, assuming
the previously approved suites add 12 and 10 allocations and the intentional
damage-checkout allocation rolls back. These are projections, not test results;
never reset either counter to match them.

## Task 5.2B.3.8.8: Remaining Activity wrapper receiver corrections

HMS-026 classifies four additional test-only receiver-binding defects in
`activityRollback.integration.test.js`. Each callback wraps `Activity.create`
through the existing helper and forwards an unmatched event with
`original.apply(this, args)`. Because an arrow callback keeps lexical `this`,
it cannot receive the Activity model receiver supplied by the helper's
`wrapper.call(this, original, args)` invocation. The four callbacks are:

- Registration rollback: intercepts `account.register`; any unmatched Activity
  event is forwarded.
- Student email synchronization rollback: intercepts
  `student.contact.update`; any unmatched Activity event is forwarded.
- Maintenance cancellation rollback: intercepts `maintenance.cancel`; any
  unmatched Activity event is forwarded.
- Nontransactional best-effort Activity failure: intercepts the operation's
  expected create action and forwards any unmatched event.

All four callbacks are now normal async functions. Their predicates, arguments,
session handling, failure injection, assertions, return values, and wrapper
restoration are unchanged. Together with the two corrections documented under
Task 5.2B.3.8.7, every callback that forwards using dynamic `this` now receives
the Activity model. No production files or shared wrapper helpers were
changed. The issue is test-only; actual transaction behavior still requires a
real replica-set execution.

There remain 67 registered integration test cases. From the independently
verified baseline Payment 104 and Maintenance 68, the full serial regression
is projected at Payment 117 and Maintenance 79. This assumes the existing
approved suites add 12 and 10 allocations and the Activity rollback suite adds
one committed allocation to each counter. These syntax-only callback changes
add no cases and alter no allocation path, so the projection is unchanged.
These values are projections, not results of this offline task. The previous
inventory reported all eight business collections empty; run an independent
inventory after authorized real integration execution to verify cleanup and
actual counter values.

## Task 5.2B.3.8.10: Student deletion diagnostic initialization

HMS-027 was a test-only diagnostic initialization defect. The Student deletion
rollback test now initializes `diagnostic.activityInvocations` as an empty
array before the Activity wrapper can record events. This allows the earlier
`room.student_release` Activity to be recorded and forwarded, then permits the
test to observe the deletion mutations and inject its controlled failure at
the intended `student.delete` Activity. Existing assertions and transaction
behavior are unchanged. The offline checks do not verify these database
observations; rerun the complete serial suite against the approved replica set
to validate rollback at the intended failure point.

## Task 5.4.24.8: Development seed consistency integration coverage

The offline seed tests verify all-empty seeding, pre-write rejection of mixed
partial data, idempotent no-op behavior when the sample collections are already
populated, and transaction rollback after an injected mid-seed failure. The
serial database integration suite also includes a real transaction test for
seed consistency. It requires the Hostel, Student, Room, Bed, Allotment,
Payment, MaintenanceTicket, and Activity collections to be empty in the
approved isolated test database; it fails explicitly if this precondition is
not met.

The real test tracks every inserted document by its returned MongoDB `_id` and
removes only those exact fixtures in `finally` cleanup. Identifier counter
documents are persistent and are not cleaned up or reset. A successful seed
integration execution allocates eight payment IDs and five maintenance IDs;
the counters therefore remain advanced by 8 and 5 even after fixture cleanup.
Never reset those sequences to match a previous baseline. This integration case
has been added but was not executed during Task 5.4.24.8; run it only during the
separately authorized VS Code integration-test step against the isolated
replica set after confirming its empty-collection precondition.

The seed preflight reads the eight collection counts sequentially in the same
transaction session; MongoDB does not support overlapping operations on one
transaction session. Startup readiness steps in the seed CLI are invoked as
zero-argument callbacks so values returned by earlier promises are not passed
as options to later checks. If a write-phase transaction reports an error, the
CLI reports that commit outcome may be uncertain and instructs the operator to
inspect before retrying. The test seeds with preassigned, unique `_id` values;
on a failed or uncertain outcome it registers only those exact IDs for cleanup.
It never performs a broad cleanup or resets identifier counters.

## Task 5.7.1B: canonical Hostel, Bed, and Allotment coverage

`hostelBedAllotment.integration.test.js` is registered last in the serial
`test:integration` command. It uses the guarded local replica set and exact-ID
fixture cleanup. The real HTTP coverage creates canonical Room/Bed inventory,
verifies Office Staff bed visibility and allocation, checks Student-owned
allotment history, rejects duplicate Bed allocation and occupied-Bed
maintenance, enforces Admin/Warden maintenance permissions, and verifies
release synchronization across Allotment, Student, and Room records. This adds
one parent test case; the expected cumulative registration is 70 tests based
on the reported 69-case prior run. This new integration test was prepared but
not executed during Task 5.7.1B.

Production startup is stricter than the fixture helper: an existing database
must have an active H01 Hostel, a Bed for every active Room capacity unit,
consistent active Allotments, and matching Student/Room compatibility
projections before listening. No housing migration is performed by this test
harness or ordinary startup. See `HOUSING_MIGRATION.md` before upgrading an
existing database.

## Milestone C identity and application integration preparation

The ordinary serial suite appends `application.integration.test.js` and
`identity.integration.test.js` to the ten existing database, authentication,
registration, Student/Room, check-in, payment, maintenance, account, Activity,
and Hostel/Bed/Allotment suites. The application suite contains one parent
and eight nested real database cases. The identity suite contains one parent
and ten nested real database cases. In addition to verification-correction
versus approval, it distinguishes an unverified approval attempt from a verified
application approval racing direct Student creation. Based on the reported
71-case baseline, the expected ordinary integration count was 91. The later
authorized C.5.5.4 run passed 91/91; that historical result does not assert
current database contents. These tests are not included in `npm test`.

The guarded HTTP helper now requires canonical identity readiness before it
listens. It never migrates the database. Before a later authorized HTTP run,
prepare only the explicitly selected ordinary test database with the existing
operator-controlled identity migration. First obtain a fresh verified test
backup, stop other writers, and set `APPLICATIONS_ENABLED=false`. The migration
can persist canonical indexes, version 1 completion metadata, and one migration
Activity entry. It does not run automatically from either test script.
The backup and maintenance-window flags are operator confirmations, not checks
performed by the utility. Supply them only after a fresh backup has been
independently verified, writers have been stopped, and the migration target has
been independently confirmed. Do not use those flags during read-only preflight.

In a dedicated VS Code PowerShell terminal, preserve and restore the process
variables as follows:

```powershell
$hmsNames = @('NODE_ENV', 'HMS_IDENTITY_MIGRATION_URI', 'APPLICATIONS_ENABLED')
$hmsSaved = @{}
foreach ($name in $hmsNames) { $hmsSaved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $env:NODE_ENV = 'test'
    $env:HMS_IDENTITY_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
    $env:APPLICATIONS_ENABLED = 'false'
    npm run migrate:identity -- --target=integration --mode=apply `
      --confirm-target=INTEGRATION:hms_test_integration `
      --verified-backup-confirmed --maintenance-window-confirmed `
      --application-traffic-disabled-confirmed
    if ($LASTEXITCODE -ne 0) { throw 'Guarded integration identity migration failed; preserve state and investigate read-only.' }
}
finally {
    foreach ($name in $hmsNames) {
        if ($null -eq $hmsSaved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
        else { Set-Item -Path "Env:$name" -Value $hmsSaved[$name] }
    }
    Remove-Variable hmsNames, hmsSaved -ErrorAction SilentlyContinue
}
```

Only after successful identity migration and independent readiness verification,
run the ordinary HTTP suite with the exact `hms_test_integration` URI. The
PowerShell command sets `APPLICATIONS_ENABLED=false` so application traffic is
disabled during any separate migration apply. `withTestServer()` validates the
test environment, sets the process-local feature flag to `true` before importing
`server` (the configuration and application router capture it at module load),
starts the ephemeral test server, and restores the original environment value
in `finally`. Therefore the HTTP application workflows run only in the guarded
test server; the development feature flag is not changed. Disabled-route
behavior is separately exercised by the offline `application routes stay
disabled by default until the explicit feature flag is enabled` test in
`applicationApi.test.js`.

```powershell
$hmsNames = @('NODE_ENV', 'MONGO_URI', 'JWT_SECRET', 'APPLICATIONS_ENABLED')
$hmsSaved = @{}
foreach ($name in $hmsNames) { $hmsSaved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $env:NODE_ENV = 'test'
    $env:MONGO_URI = 'mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs'
    $env:JWT_SECRET = 'hms-integration-test-only-secret-do-not-use-outside-tests'
    $env:APPLICATIONS_ENABLED = 'false'
    npm run test:integration
    if ($LASTEXITCODE -ne 0) { throw 'Ordinary integration tests failed; inspect exact fixture ownership and database state before retrying.' }
}
finally {
    foreach ($name in $hmsNames) {
        if ($null -eq $hmsSaved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
        else { Set-Item -Path "Env:$name" -Value $hmsSaved[$name] }
    }
    Remove-Variable hmsNames, hmsSaved -ErrorAction SilentlyContinue
}
```

The ordinary integration helper requires only `MONGO_URI` for database
selection; there is no `TEST_MONGO_URI` process-variable requirement or
fallback. The similarly named value in `milestone1.test.js` is a local constant
used by mocked environment-validation tests and is not used to connect to
MongoDB. The helper rejects any URI other than the exact loopback integration
replica-set URI before connection.

The separate `identityMigration.integration.test.js` suite is registered only
as `test:integration:identity-migration`; it is not part of `test:integration`.
It uses only
`mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs`,
requires explicit `NODE_ENV=test` and `HMS_IDENTITY_MIGRATION_URI`, and never
uses `MONGO_URI` or dotenv. It accepts a pristine empty legacy target or a
fully verified completed target; unknown, partial, or unexpectedly populated
state stops the run. A first fresh run prepares legacy indexes and synthetic
records, tests conflict/dry-run behavior, injects an index-preparation failure,
checks required-Activity transaction rollback, applies migration, checks
preserved identities/housing/history/counters and physical index definitions,
proves the real partial unique Student registration-key index rejects a
duplicate, and checks readiness against incorrect physical index options,
incomplete metadata, and inconsistent ownership. It then verifies repeated
apply is a no-op. The first legacy run registers eight cases (one parent plus
seven nested cases); these checks are assertions inside existing cases. A
completed no-op rerun registers two. Counts are prepared expectations, not
executed results.

The rehearsal leaves canonical identity/application indexes, the completed
migration metadata, exactly one system migration Activity event, and the two
verified synthetic counters (`payment.sequence = 12`, `maintenance.sequence =
19`) after successful cleanup. The unrelated Payment index is also retained.
The fixture includes a canonical synthetic Hostel, Room, three Beds, and an
active verified Allotment; exact documents are compared before and after
migration. On a verified legacy or completed path, all synthetic Student,
User, application, identity claim, housing, payment, maintenance, check-in,
registration-code, and ordinary fixture Activity records are cleaned by exact
IDs in `finally`. In a fresh run that reaches a known legacy or controlled
failure state, both exact synthetic counter records are also cleaned.
After a verified completion, cleanup retains counters only when the exact
completion metadata and its linked migration Activity exist and both expected
sequences still match. The completed-state rerun verifies the whole expected
inventory, linked metadata and Activity, counters, indexes, readiness, and
absence of leftover fixtures before and after no-op checks. Exact legacy index
restoration is limited to the two expected, explicitly injected failure cases
after their failure is confirmed. An unexpected or uncertain `applying` marker
does not trigger index restoration or fixture cleanup; the state is preserved
for read-only investigation, and a later run fails closed. No
`dropDatabase`, collection drop, unrestricted `deleteMany`, counter reset, or
counter decrement is used.

### Empty ordinary integration database after fixture cleanup

The ordinary integration suites use exact-ID-owned fixtures and remove their
business records during `finally` cleanup. After a successful run, the
expected state is an empty business inventory, with the completed identity
migration metadata, its single migration-completion Activity, required
indexes, and identifier counters retained. Payment and maintenance counters
advance normally during tests and are never reset by cleanup.

This empty post-test state intentionally has no active H01 Hostel. Production
startup requires H01 and valid canonical housing inventory, so starting the
application directly against the cleaned `hms_test_integration` database will
fail housing readiness. That is expected for the disposable HTTP-test target:
tests create and clean up their own housing fixtures. Do not insert H01, run a
seed, or weaken readiness to make this database a persistent application
environment. The housing migration utility does not authorize
`hms_test_integration` as a housing-migration target. Use a separately
approved supported environment, such as the guarded demo target, if a
persistent application instance is needed.

The tests use actual MongoDB transactions, unique indexes and real HTTP
requests when executed against the dedicated replica set. The ordinary
migration apply and database-dependent suites must be run only in the order
above and only against their separately named databases.

### Dedicated identity migration rehearsal command

The rehearsal suite is separate from the ordinary HTTP suite. It accepts only
the dedicated `hms_test_identity_migration` database, requires the test
environment explicitly, verifies the live one-member writable replica set,
and refuses unknown or partially migrated inventory. On a first run against a
confirmed empty legacy target it prepares synthetic legacy indexes and
fixtures, then performs dry-run, conflict, injected DDL failure, transaction
rollback, migration, preservation, and repeat-no-op checks. A first clean run
registers eight cases; a completed-state verification rerun registers two.
These are prepared counts and have not been executed as part of C.5.1.

Use a dedicated VS Code PowerShell terminal. This command preserves and
restores each process variable it sets; it does not use `MONGO_URI`, load the
development URI, or alter persistent shell/user environment settings:

```powershell
$hmsNames = @('NODE_ENV', 'HMS_IDENTITY_MIGRATION_URI', 'APPLICATIONS_ENABLED')
$hmsSaved = @{}
foreach ($name in $hmsNames) { $hmsSaved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $env:NODE_ENV = 'test'
    $env:HMS_IDENTITY_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs'
    $env:APPLICATIONS_ENABLED = 'false'
    npm run test:integration:identity-migration
    if ($LASTEXITCODE -ne 0) { throw 'Identity migration rehearsal failed; preserve the database and inspect it read-only before retrying.' }
}
finally {
    foreach ($name in $hmsNames) {
        if ($null -eq $hmsSaved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
        else { Set-Item -Path "Env:$name" -Value $hmsSaved[$name] }
    }
    Remove-Variable hmsNames, hmsSaved -ErrorAction SilentlyContinue
}
```

The rehearsal's physical index preparation is scoped to the dedicated target.
Compatible indexes persist after execution; only the two specifically
approved obsolete application identity/session unique indexes are removed by
the migration after reserved-claim guards are verified. The synthetic fixture
manifest uses exact ObjectIds, and cleanup removes only tracked fixture records
in dependency order. The completed migration metadata, its one system Activity
record, and canonical identity indexes are intentionally persistent. The
synthetic payment and maintenance counters are verified unchanged through
migration and retained by exact ID only after the completed marker and its
linked Activity are independently verified. If a fresh run fails before
completion, cleanup removes only those two exact synthetic counter IDs after a
known legacy or controlled-failure state. No existing counter is reset or
deleted. An unexpected interrupted or uncertain run is not automatically
repaired, rolled back, or cleaned; it is preserved for read-only inspection,
and the next run refuses the partial state. `npm test`
continues to run only offline backend tests and never invokes either real
integration command.

The approved rehearsal runs subsequently completed with 8/8 cases on the fresh
legacy fixture and 2/2 cases on the completed-state rerun. These are execution
results, not instructions to repeat the rehearsal or reset its database.

### Milestone D renewal and transfer verification

The serial ordinary integration command includes
`renewal.integration.test.js` and `transfer.integration.test.js`. The latest
authorized run completed **94/94 integration tests**, including Pending-only
physical index enforcement, transaction rollback, Student ownership, renewal
and transfer lifecycle behavior, and concurrent competing operations. Exact-ID
fixture cleanup completed, and the integration database retained its completed
identity migration metadata, migration Activity, indexes and valid counters.
The backend offline suite now passes **325/325**. The focused
`housingMigrationFixture.test.js` run passed **6/6** after its offline model
map and synthetic fixture definitions were aligned with the empty
RenewalRequest and TransferRequest collections required by the current index
and inventory checks. No production code changed for this correction.

Frontend verification completed with 76/76 tests, TypeScript checking passed,
and the production build passed. Mongoose emitted deprecation warnings for the
legacy `new` option; this did not affect the run. Browser acceptance of the
Student and administrative renewal and transfer workflows was reported by the
user; it was not independently repeated during this verification.

Renewal requests are Student-owned and may be submitted/cancelled by the
Student; Admin and Warden decide them, while Office Staff has review-only
access. Transfer requests follow the same decision roles and require an
available destination Bed to be revalidated at approval; request-time
availability is not reserved. Both workflows log state changes in their
transactions. The Pending-only partial unique indexes must be added through
the guarded additive housing index preparation procedure before startup; do
not drop or replace existing indexes or enable automatic index creation.

### Milestone E visitor management verification

The visitor workflow supports Student-owned pre-registration/history and
cancellation, Admin/Warden queue and lifecycle management, Security Staff's
limited operational queue, and Office Staff's read-only queue. The bounded
host selector searches eligible Students by name or registration number and
returns a minimal host projection; registration and check-in recheck verified
housing eligibility. Conditional lifecycle updates, Bed fencing for concurrent
eligibility changes, and required Activity records share transactions.
At the visitor milestone, VisitorVisit's three non-unique history/queue
indexes were among the 18 required startup indexes. Notice added two more, for
the current total of 20. The VisitorVisit indexes are prepared only through the
existing guarded additive procedure.

The final serial integration run passed **104/104** tests, including visitor
host lookup/privacy, competing transitions, eligibility races, transaction
rollback, and fixture cleanup. The complete backend offline suite passed
**348/348**; frontend tests passed **83/83**, TypeScript checking passed, and
the production build passed. The post-run read-only check confirmed all 18
indexes, transaction and identity readiness, completed identity metadata with
its single linked completion Activity, and valid counters (payment 411,
maintenance 307). All business fixture collections were empty. As expected
for the disposable integration database after fixture cleanup, housing startup
readiness reports that H01 is absent; do not seed H01 into this test database.

The project owner reported successful manual visitor browser acceptance; it
was not independently repeated as part of this run. A prior targeted transfer
regression was also reported successful, and the current full integration run
passed its transfer workflow suite. The separate supported `hms_demo_v2`
initialization is documented in the migration runbooks. The original
`hms_demo` remains unchanged because its legacy Student room projection
correction is deferred pending the required encrypted-backup prerequisite.
See [`DEPLOYMENT.md`](../DEPLOYMENT.md) for this status and the remaining
backend network-binding concern: `server.js` does not currently specify a host,
so deployments must verify listener ownership and restrict direct API access
at the firewall/reverse proxy.

## Notice management and reader interface

All authenticated roles can read only active Published Notices whose audience
matches the reader. An audience is either all authenticated users or selected
institutional roles. Admin and Warden can create and edit Drafts, publish
Drafts, and archive Draft or Published notices; other roles have no management
controls. Notices use bounded plain-text titles and bodies, the General,
Academic, Maintenance, Fees, or Emergency categories, and Normal or Important
priority. Expiry is evaluated from `expiresAt`; expired notices are hidden from
ordinary readers and are not given a stored Expired status. Only Drafts and
active Published notices can be edited; Archived notices are terminal. There is
no scheduler, permanent deletion, attachment, read tracking, or external
notification.

Creation, editing, publication, and archival use conditional lifecycle updates
and required Activity logging in the same transaction. An Activity failure
rolls back the corresponding Notice operation. Reader list and detail routes
apply the same audience and expiry rules, bounded pagination, and safe response
projections. The dedicated Notices page is available to authenticated roles;
the Student dashboard displays up to three recent notices and links to the full
page. Admin and Warden receive management controls on that page.

The two non-unique Notice indexes are included in guarded additive housing
preparation and startup readiness. They are also checked by the demo-only
`prepare:demo-v2:notice-indexes` procedure described below. Focused offline and
real integration tests cover role permissions, audience and expiry filtering,
lifecycle transitions, concurrency, Activity rollback, pagination, and privacy.

## Final Notice verification — F.4.3

The project owner reported successful manual browser acceptance; browser
acceptance was not independently repeated for this verification. The final
backend offline suite passed **360/360**, the serial real MongoDB integration
suite passed **104/104**, and frontend tests passed **86/86**. TypeScript
verification and the production build passed. The build emitted Vite warnings
about its native config loader compatibility and a bundle chunk over 500 kB.

The integration run used only
`mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs`. Its
post-run read-only verification found all **20/20** required indexes,
transaction and identity readiness, valid payment and maintenance counters
(payment 432, maintenance 323), and completed canonical identity migration
metadata. All test-owned business fixture collections were empty; the single
identity-migration completion Activity remained. The counters advanced from
411/307 during legitimate test allocations and were not reset.

## Narrow hms_demo_v2 Notice-index exception

The separate `prepare:demo-v2:notice-indexes` command is an operator-confirmed,
exact-target exception for the two predefined non-unique Notice indexes only.
It requires `NODE_ENV=test`, the exact `HMS_NOTICE_INDEX_URI`,
`HMS_NOTICE_WRITES_QUIESCED=true`, `--confirm-target=DEMO_V2:hms_demo_v2`, and
`--writes-quiesced-confirmed`. It accepts only hms_demo_v2 on 127.0.0.1:27018
in hmsTestRs and only when `notices` is absent or empty. It creates only missing
compatible indexes; it never replaces indexes or writes business documents.
It requires demo application writers to be quiesced. The authorized use was
limited to the empty `hms_demo_v2.notices` collection. This exception does not
change backup requirements for any other target, collection, migration,
counter, or data operation, and it does not grant permission to access other
demo or operational databases.

## Narrow hms_demo_v2 Complaint-index exception

`prepare:demo-v2:complaint-indexes` is a separate operator-confirmed exception
for the three predefined non-unique Complaint indexes. It requires
`NODE_ENV=test`, `HMS_COMPLAINT_INDEX_URI` to exactly equal
`mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs`,
`HMS_COMPLAINT_WRITES_QUIESCED=true`,
`--confirm-target=DEMO_V2_COMPLAINTS:hms_demo_v2`, and
`--writes-quiesced-confirmed`. It verifies the exact database and the writable
`hmsTestRs` primary at `127.0.0.1:27018`. The `complaints` collection must be
absent or empty. The procedure creates only missing compatible Complaint
history/queue indexes; it does not replace indexes or write business documents.
It requires all application writers to be quiesced. This exception is limited
to these indexes and this fictional demo database. Ordinary migration, backup,
data, counter, and other index safeguards remain unchanged.

After the owner separately authorizes index creation and confirms writes are
quiesced, the guarded command is:

```powershell
$env:NODE_ENV = 'test'
$env:HMS_COMPLAINT_INDEX_URI = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs'
$env:HMS_COMPLAINT_WRITES_QUIESCED = 'true'
npm.cmd run prepare:demo-v2:complaint-indexes -- --confirm-target=DEMO_V2_COMPLAINTS:hms_demo_v2 --writes-quiesced-confirmed
```

Restore the process environment variables after execution. Do not run the
command while application writes are active.

## Complaint lifecycle and final verification — G.4.3

Complaints are available only to linked, non-archived Students and to Admin
and Warden managers. Student submission does not require an active allotment;
Students can view or mutate only their own records. The manager queue supports
bounded pagination and status/category filters, assignment to active Admin or
Warden accounts, investigation, information requests, resolution, rejection,
and confidential notes. Students can respond to information requests, cancel
Submitted complaints, accept a resolution, or reopen a Resolved complaint with
a reason. Resolution history is retained when a complaint is reopened. Closed,
Cancelled, and Rejected complaints are terminal.

Student-visible responses and resolution history are returned separately from
management-only internal notes. The Student response projection omits internal
notes and management actor identifiers. Complaint content is not copied into
Activity descriptions. Successful mutations use atomic conditional updates and
write the required Activity event in the same transaction; Activity failure
rolls the operation back. Routine repairs remain in Maintenance and are not
duplicated as Complaints.

The three Complaint history/queue indexes are part of the 23 required indexes.
The narrowly scoped `prepare:demo-v2:complaint-indexes` command and its
operator/writer-quiescence guards are documented above. It is limited to the
empty or absent Complaint collection in hms_demo_v2 and does not change ordinary
backup or migration safeguards.

The owner reported successful completion of all seven Complaint browser
acceptance stages; browser behavior was not independently re-tested here. The
owner also reported inconsistent frontend connectivity when using `localhost`
versus `127.0.0.1`. That observation is recorded without an independently
verified cause.

G.4.3 verification results: backend offline **388/388**; frontend **92/92**;
TypeScript check passed; production build passed with the existing Vite native
config-loader and large-chunk warnings. During G.4.3.1, one controlled serial
integration rerun reported **106 tests, 106 passed, 0 failed**, with empty
stderr and native `cmd.exe` exit code **0**. The earlier report had only the
test reporter summary and enclosing PowerShell command exit code **1**; its
stdout, stderr, and immediate child-process exit code were not retained.
Consequently, that earlier discrepancy's precise cause cannot be established
from the saved evidence. It did not recur in the controlled run, and no test
failure or teardown error was observed. Capture both streams and the immediate
native exit code separately if the discrepancy recurs.

Read-only post-run verification of only
`mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs` found
23/23 required indexes, transaction/counter/identity readiness, all test-owned
business fixture collections empty, the one migration-completion Activity and
completed identity migration metadata preserved. Before the controlled run,
payment and maintenance counters were 453/339; afterward they were 474/355.
The increases reflect legitimate test allocations; neither counter was reset.
The integration database is intentionally at rest without H01; the
HTTP test harness creates a fixture-owned H01 before housing checks and removes
it during cleanup. Application startup outside that harness still requires the
documented canonical housing prerequisites.

## H.8 final regression and database verification

The final backend offline suite passed **433/433** with native exit code **0**.
The complete serial integration command passed **120/120**, exit code **0**,
with empty stderr. The frontend suite passed **108/108**, TypeScript checking
passed, and the production build exited **0**. The build still reports the Vite
native config-loader notice and a chunk-size warning above 500 kB. The focused
CORS preflight test is included in the backend offline suite and requests
`Authorization`, `Content-Type`, and `Idempotency-Key` on the settlement path;
it permits configured `localhost` and `127.0.0.1` origins and rejects an
unconfigured origin.

The first post-change backend run exposed a stale offline readiness test double
that lacked AcademicSession, FeeStructure, and FeeLiability collection mappings;
after the test-only fixture correction, all 433 backend tests passed. The first
host integration run passed 115/120. Five failures came from two stale test
assumptions: the financial test asserted a historical fixed maintenance counter
instead of preserving its observed pre-suite value, and the identity suite
submitted applications without its required Active AcademicSession fixture.
The financial assertion now compares to the captured starting sequence, and
the identity suite creates and cleans an exact fixture-owned Active session.
The affected files passed 19/19, then the complete serial suite passed 120/120.
No production code was changed for these corrections.

Final read-only verification was restricted to
`mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs`. It
confirmed a writable `hmsTestRs` primary, **33/33 required indexes**, 68 total
physical indexes, transaction and identity readiness, completed identity
migration metadata, and valid non-reset counters (payment **605**,
maintenance **387**). All fixture-owned business collections were empty; the
one pre-existing migration Activity remained. Counter increases reflect normal
integration allocations. The database is intentionally at rest without H01:
the HTTP harness creates its own H01 fixture for housing readiness and removes
it afterward. No H01 was inserted for this verification.

The owner previously reported browser acceptance of project workflows and
reported that the settlement CORS correction was browser-tested. H.8 itself
did not perform browser or Compass acceptance. The earlier Compass observation
of zero managed settlements is historical, not a current settlement inventory.

Remaining limitations: the encrypted demo backup has not had an isolated
restore rehearsal; report aggregation performance needs production-sized query
plan review; Vite warnings remain as described above; and production HTTPS,
secret management, reverse-proxy/CSP, and deployment readiness are not certified
by these local test results.

### I.2 session-authentication checkpoint

After the historical H.8 run above, I.2 reported 11/11 focused AuthSession
offline tests, 9/9 real AuthSession integration tests, 14/14 frontend logout
tests, and 35/35 required indexes. The two added index definitions and the
session policies are recorded in [IDENTITY_FOUNDATION.md](IDENTITY_FOUNDATION.md)
and [the final security summary](../docs/final/SECURITY_AND_ROLES.md). These
are historical checkpoint results, not a rerun for this documentation task;
the H.8 120/120 count and its 33-index inventory remain unchanged as evidence
from their earlier date.

### I.4.1A final regression resolution

The final backend offline suite passed **448/448** (native exit code 0); the
complete serial integration suite passed **129/129** (native exit code 0,
stderr empty). The previously completed frontend suite passed **114/114**,
TypeScript and production build also passed; frontend checks were not repeated
because this task made no frontend changes. Existing Vite config-loader and
large-chunk warnings remain.

The post-session legacy-token fixture failures were fixed by creating
fixture-owned AuthSession records and session-backed JWTs; explicit legacy
rejection cases remain unchanged. The four later reported failures were two
leaf assertions plus their failing parent and one seed test: the registration
Activity rollback assertion expected 500 instead of the generic 503 returned
when required auth/audit storage fails; the Activity history error was a
cascade because the assertion prevented the registration retry from
initializing its User fixture; and the development-seed precondition rejected
retained authentication failure audits. The seed guard now treats only
`auth.login.failure` with `actorType=system` and
`resourceType=authentication` as allowable existing audit records. Unknown,
malformed and unrelated Activity still block seeding. The seed integration
test verifies exact preservation of those records. Affected integration files
passed **22/22** and focused seed offline tests passed **13/13** before the
final runs.

Read-only preflight and final verification were restricted to
`mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs`. They
confirmed the writable `hmsTestRs` primary, **35/35 required indexes**,
transaction/identity readiness, completed identity migration metadata, and
empty test-owned business collections. Final counters were payment **700**
and maintenance **437**; neither was reset. Sixteen Activity records remained:
one migration completion event and 15 generic system/authentication
failed-login audit events. No test-owned business or Activity fixtures
remained. H01 is intentionally absent at rest and is created and removed by
the per-suite HTTP harness.
