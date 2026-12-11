# Canonical Identity Migration and Readiness

This runbook covers C.3.6.5. The migration command is an operator-controlled CLI. It is never run by the API at startup. Startup only verifies the completed migration and its indexes. Keep application traffic stopped and `APPLICATIONS_ENABLED=false` for all apply work.

## Supported targets

The utility accepts only these local, single-member replica-set targets. It requires an explicit target, an explicit URI in `HMS_IDENTITY_MIGRATION_URI`, and matching `NODE_ENV`. It never loads dotenv and never falls back to `MONGO_URI`.

| Target | `NODE_ENV` | Host | Port | Database | Replica set |
| --- | --- | --- | ---: | --- | --- |
| development | `development` | `127.0.0.1` | 27017 | `hostel_management_system` | `hmsDevRs` |
| integration | `test` | `127.0.0.1` | 27018 | `hms_test_integration` | `hmsTestRs` |
| rehearsal | `test` | `127.0.0.1` | 27018 | `hms_test_identity_migration` | `hmsTestRs` |
| demo | `test` | `127.0.0.1` | 27018 | `hms_demo` | `hmsTestRs` |
| demo_v2 | `test` | `127.0.0.1` | 27018 | `hms_demo_v2` | `hmsTestRs` |

Credentials, alternate hosts, extra URI options, standalone servers, secondaries and other databases are rejected. The utility independently checks the connected database identity, one-member writable primary, replica-set name and read-only transaction capability. It prints no URI or credential value.

### Empty demo initialization

The `demo` and `demo_v2` targets are exact, separately approved allowlist
entries for their corresponding isolated databases; other demo names are
rejected. Empty bootstrap requires an empty business inventory, `NODE_ENV=test`,
`APPLICATIONS_ENABLED=false`, the exact URI in
`HMS_IDENTITY_MIGRATION_URI`, and explicit `--initialize-empty`,
`--confirm-empty=DEMO:hms_demo:EMPTY`, `--confirm-target=DEMO:hms_demo`,
`--demo-bootstrap-confirmed`, and
`--application-traffic-disabled-confirmed` confirmations. Identity migration
prepares identity/application indexes and completion metadata; it does not
create identifier counters, housing inventory, an administrator, or sample
records. Follow the separate demo counter initialization and housing migration
procedures only after identity initialization succeeds. Those procedures also
require the exact demo target and keep application traffic disabled. Never use
the demo procedure for `hms_test_integration` or a populated database.

The approved empty-demo sequence is identity bootstrap, counter initialization,
then housing initialization. For `hms_demo_v2`, use `--target=demo_v2`,
`--confirm-target=DEMO_V2:hms_demo_v2`, and
`--confirm-empty=DEMO_V2:hms_demo_v2:EMPTY`, with the exact URI from the target
table for each step. The same empty-inventory, traffic-off, and startup
readiness safeguards apply. Run from the repository root with application
traffic disabled and restore the process variables after the operation:

`hms_demo_v2` is the supported separate visitor-acceptance demo target. The
original `hms_demo` remains untouched and is deferred: a previously identified
Student room projection inconsistency still needs a separately authorized
correction, and the documented encrypted-backup prerequisite was unavailable
for that recovery. Do not use the `hms_demo_v2` initialization procedure to
repair or replace `hms_demo`.

```powershell
$hmsNames = @('NODE_ENV', 'APPLICATIONS_ENABLED', 'HMS_IDENTITY_MIGRATION_URI', 'HMS_DEMO_COUNTER_URI', 'HMS_HOUSING_MIGRATION_URI')
$hmsSaved = @{}
foreach ($name in $hmsNames) { $hmsSaved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
try {
    $env:NODE_ENV = 'test'
    $env:APPLICATIONS_ENABLED = 'false'
    $env:HMS_IDENTITY_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs'
    npm run migrate:identity -- --target=demo --mode=apply `
      --confirm-target=DEMO:hms_demo --demo-bootstrap-confirmed `
      --initialize-empty --confirm-empty=DEMO:hms_demo:EMPTY `
      --maintenance-window-confirmed --application-traffic-disabled-confirmed
    if ($LASTEXITCODE -ne 0) { throw 'Demo identity initialization failed; inspect hms_demo read-only before retrying.' }

    $env:HMS_DEMO_COUNTER_URI = 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs'
    node backend/scripts/initializeDemoCounters.js
    if ($LASTEXITCODE -ne 0) { throw 'Demo counter initialization failed; inspect hms_demo read-only before retrying.' }

    $env:HMS_HOUSING_MIGRATION_URI = 'mongodb://127.0.0.1:27018/hms_demo?replicaSet=hmsTestRs'
    npm run migrate:housing -- --target=demo --mode=apply `
      --confirm-target=DEMO:hms_demo --demo-bootstrap-confirmed `
      --application-traffic-disabled-confirmed
    if ($LASTEXITCODE -ne 0) { throw 'Demo housing initialization failed; inspect hms_demo read-only before retrying.' }
}
finally {
    foreach ($name in $hmsNames) {
        if ($null -eq $hmsSaved[$name]) { Remove-Item -LiteralPath "Env:$name" -ErrorAction SilentlyContinue }
        else { Set-Item -Path "Env:$name" -Value $hmsSaved[$name] }
    }
    Remove-Variable hmsNames, hmsSaved -ErrorAction SilentlyContinue
}
```

Identity bootstrap creates the identity/application indexes and completion
metadata only. The counter utility inserts or verifies the two counters only
when the exact demo database has an empty business inventory. Housing
initialization then creates the canonical H01 record. These commands do not
create a user or sample records. Never rerun bootstrap commands over a populated
demo; inspect the target read-only and use the approved operational workflow.

## Read-only dry run

Use a dedicated PowerShell terminal. Set only the target variables for the selected operation; preserve and restore any prior values in your shell. The development target is shown here:

```powershell
$previousNodeEnv = $env:NODE_ENV
$previousMigrationUri = $env:HMS_IDENTITY_MIGRATION_URI
try {
  $env:NODE_ENV = 'development'
  $env:HMS_IDENTITY_MIGRATION_URI = 'mongodb://127.0.0.1:27017/hostel_management_system?replicaSet=hmsDevRs'
  npm run migrate:identity -- --target=development --mode=dry-run
} finally {
  if ($null -eq $previousNodeEnv) { Remove-Item Env:NODE_ENV -ErrorAction SilentlyContinue } else { $env:NODE_ENV = $previousNodeEnv }
  if ($null -eq $previousMigrationUri) { Remove-Item Env:HMS_IDENTITY_MIGRATION_URI -ErrorAction SilentlyContinue } else { $env:HMS_IDENTITY_MIGRATION_URI = $previousMigrationUri }
}
```

For rehearsal, use `NODE_ENV=test` and URI `mongodb://127.0.0.1:27018/hms_test_identity_migration?replicaSet=hmsTestRs`, with `--target=rehearsal`. Dry-run reads Student, User, HostelApplication, IdentityClaim records and index metadata. It does not create a collection, index, migration marker, or document. Output includes counts, conflict codes, record IDs for review, planned counts, and index definitions; it omits personal values, password hashes, access-secret hashes, registration codes and database credentials.

The `integration` target is a separate, explicitly confirmed preparation path for the ordinary real-HTTP suite. It uses the exact `hms_test_integration` URI and is never selected automatically by `npm test` or by the HTTP test helper. Run it only after confirming this dedicated test database is the intended migration target; it performs the same duplicate-aware migration and can leave persistent identity/application indexes, migration metadata, and one migration Activity record. The dedicated identity migration rehearsal remains exclusively on `hms_test_identity_migration`.

The preflight detects canonical registration/email collisions, orphan User links, invalid existing claims, Student/User mismatches, ambiguous archived Student/disabled unlinked User cases, duplicate verified application identities and incomplete application ownership. Conflicts block the whole apply before index DDL or document writes. Identity ownership is not inferred from equal email strings alone. A Student-owned email claim containing a retained `linkedUserId` is the reliable archival linkage evidence; it does not relink the disabled User. Without such evidence, a potentially matching archived Student and disabled unlinked User is a blocker for institutional review. Historical registration aliases are never invented.

## Apply requirements and command

Before apply, obtain a fresh verified backup using [the repository backup and recovery runbook](../BACKUP_RESTORE.md), stop the API and all other writers, confirm a maintenance window, and ensure application traffic is disabled. Keep a copy of the dry-run report. Apply requires all of these explicit confirmations even for rehearsal:

```powershell
npm run migrate:identity -- --target=development --mode=apply `
  --confirm-target=DEVELOPMENT:hostel_management_system `
  --verified-backup-confirmed --maintenance-window-confirmed `
  --application-traffic-disabled-confirmed --development-target-confirmed
```

For rehearsal replace the target and confirmation with:

```powershell
npm run migrate:identity -- --target=rehearsal --mode=apply `
  --confirm-target=REHEARSAL:hms_test_identity_migration `
  --verified-backup-confirmed --maintenance-window-confirmed `
  --application-traffic-disabled-confirmed
```

The command canonicalizes Student registration keys and Student/User email storage, retains the Student registration display value and all existing IDs, creates only missing current ownership claims, attaches a Student email claim to a User only when the existing `User.studentId` or retained archived claim establishes the relationship, and creates verified application identity/session claims from the preserved application display values and recorded verification actor. Student and linked User email changes, claims, one system Activity entry, and completion metadata share one snapshot/majority transaction. Password hashes, roles, active state, housing, payment, maintenance, check-in, RegistrationCode, application credentials/decisions, and Activity history are preserved. Registration codes reference the Student ID and hashed code, not the email string; canonical email storage therefore does not rewrite or invalidate an otherwise valid code.

New registrations use the existing canonical normalization rules: NFKC, trimming and lowercase for registration/email identity keys; plus-addressing and dots are not rewritten. Existing raw Student registration display values are retained. Where an earlier registration change was not recorded as an identity alias, the old value cannot be reconstructed and is not guessed.

## Index transition

The utility first verifies the original 13 core indexes. A separately confirmed empty bootstrap may create the core indexes only after confirming all business and identity collections contain zero records. It never changes the existing global `Room.number` index. It then prepares the Student `{ registrationNumberKey: 1 }` unique partial index and all five model-declared IdentityClaim indexes. The five include reserved-key uniqueness, reserved-owner uniqueness, owner history, key history, and linked-User lookup; exact partial filters and simple collation are checked.

Before the first physical index change, apply writes durable `applying` metadata containing the preflight plan digest. This ensures interruption during index preparation cannot be mistaken for clean legacy state. Any index-preparation interruption leaves this marker in place and blocks automatic retries pending read-only investigation.

Only after both reserved-claim unique indexes have been verified may apply remove the two exact obsolete unconditional unique HostelApplication indexes:

- `{ registrationNumber: 1, academicSession: 1 }`
- `{ registrationNumberKey: 1, academicSessionKey: 1 }`

It then ensures the replacement nonunique lookup indexes and preserves the unique application-reference and access-secret-hash indexes. No other index is dropped. `syncIndexes()` is never used. MongoDB index DDL is outside the document transaction and does not roll back.

## Empty identity bootstrap

For a truly empty, separately approved target, use apply plus `--initialize-empty` and the exact target-specific confirmation. Example:

```powershell
npm run migrate:identity -- --target=rehearsal --mode=apply `
  --confirm-target=REHEARSAL:hms_test_identity_migration `
  --verified-backup-confirmed --maintenance-window-confirmed `
  --application-traffic-disabled-confirmed --initialize-empty `
  --confirm-empty=REHEARSAL:hms_test_identity_migration:EMPTY
```

This initializes the core and identity/application indexes and migration marker only. It does not create counters, seed records, create the initial administrator, or run the housing migration. The ordinary transaction, core-index, counter, housing, and identity startup gates all remain mandatory before the API can listen. Prepare the rest of the empty-database baseline through its separately approved procedures.

## Migration state and interruption recovery

State A is a clean legacy database: no migration marker, no IdentityClaim records, and no Student canonical-key backfills. Valid preexisting legacy Student/User/application data may produce a plan. State B has version 1 `complete` metadata and passes the full live verifier; rerun is a read-only no-op. State C includes `applying` metadata, unknown metadata, or canonical claims/Student keys without a completion marker; the command stops for independent read-only investigation.

Index DDL may have partially succeeded after the durable `applying` marker is written and before document work. Exact compatible additions are retained, but the utility does not automatically retry or resume while an `applying` marker exists. If the document transaction aborts, the marker remains `applying`; if commit outcome is uncertain, keep traffic off and verify metadata, records, claims, indexes and Activity read-only. A committed transaction changes the marker to `complete` in the same transaction as the backfill and audit event. Do not delete a marker, release a claim, repeat writes, or manually repair data without a separately approved recovery plan. Never claim rollback when commit outcome is uncertain.

The transaction is bounded to 10,000 estimated writes. Larger inventories require a separately designed resumable procedure. No transaction or unique-index behavior has been proven against MongoDB by the offline mocked suite; use the dedicated replica-set rehearsal before development apply.

## Startup and independent writers

Server startup verifies, in order, transaction capability, all core indexes, identifier counters, canonical housing, then identity indexes, migration metadata, canonical Student keys, current registration/email ownership, Student/User links, retained archived ownership, verified application claims and absence of orphaned/contradictory reserved claims. A failure keeps the identity gate closed, disconnects startup, and prevents listening. Startup is read-only and never migrates or creates indexes. It performs this inventory once at startup; authorization and ownership are still checked by normal request paths. If Mongoose emits `disconnected` or `close` after readiness opens, the process-local identity gate closes. A reconnect alone does not reopen it; restart the service so the complete startup verifier runs again before identity-dependent traffic is served.

The Admin provisioning CLI independently verifies transaction, core index, counter, housing and identity readiness after it connects. The development seed CLI independently verifies transaction, core index, counter and identity readiness. Neither imports another process's in-memory gate nor automatically migrates. Missing identity metadata or indexes block both. `APPLICATIONS_ENABLED=true` cannot bypass identity readiness or missing application/verified-claim indexes. Keep it false during migrations and until the target's startup readiness checks pass; integration-test results do not enable application traffic or establish production readiness.

## Verification limits

Offline tests exercise pure normalization, target validation, inventory analysis, index-plan compatibility, readiness behavior and mocked transaction/startup paths. They do not establish physical unique-index enforcement, actual transaction rollback, concurrent write behavior or live migration success. The rehearsal database is dedicated to identity migration and must not be `hms_test_integration`, `hms_test_housing_migration`, development, or production. Preserve all test data and counters; no seed or provisioning command is part of this runbook.
