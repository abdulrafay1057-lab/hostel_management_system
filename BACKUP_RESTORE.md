# MongoDB Backup and Recovery

This guide covers physical backups and isolated recovery for the Windows HMS
installation. A backup contains student and operational records and must be
handled as confidential data. The machine-specific rehearsal scripts are kept
outside this repository; the commands below are examples and are not scripts
distributed by HMS.

## Environments and separation

Keep each database, data directory, backup set, and restore directory distinct:

| Environment | Loopback port | Replica set | Database | Use |
| --- | ---: | --- | --- | --- |
| Development | 27017 | `hmsDevRs` | `hostel_management_dev` | Local application development |
| Integration tests | 27018 | `hmsTestRs` | `hms_test_integration` | Disposable real-database regression tests |
| Historical restore | 27019 | None (standalone) | Restored source database name | Offline recovery inspection only |

The development URI example is documented in [DEPLOYMENT.md](DEPLOYMENT.md).
Never point the HMS application, seed command, or integration suite at the
historical restore. Integration tests require their separately guarded replica
set and must not use the development or recovery data directories.

## Physical backup procedure

Physical copies must represent a consistent, closed MongoDB data directory.
For this single-node academic deployment, use a maintenance window:

1. Identify the exact Windows service, executable, configuration file, data
   path, log path, port, replica-set name, and database for the environment
   being backed up. Do not infer a data path from a folder name. Confirm service
   ownership of its listener and preserve the relevant configuration alongside
   the backup. Keep credentials and secret-manager material separate.
2. Stop the HMS API and any workers or tools that can write to that database.
   Confirm no operational writes are in progress. Back up development and
   integration environments as separate jobs to separate destinations.
3. Request a normal MongoDB shutdown through the configured Windows service or
   the verified instance's supported graceful shutdown path. Wait for the
   process to exit and confirm the listener is gone. Do not use `Stop-Process`,
   `taskkill /F`, or copy a live data directory as a substitute for a clean
   shutdown. A filesystem snapshot while MongoDB is running is acceptable only
   when its consistency guarantees have been independently established.
4. Copy the complete contents of the exact `dbPath` to a new, uniquely named
   backup directory outside the repository and outside all active database
   directories. Do not mix files from different instances or backup dates.
5. Inventory every copied file using its relative path, byte size, and SHA-256
   digest. Compare the source and destination inventories and hashes while the
   source remains unchanged. For example, from an elevated or otherwise
   authorized PowerShell session:

   ```powershell
   $source = 'C:\path\to\stopped-mongodb-dbpath'
   $backupRoot = 'D:\HMS-Backups\<environment>-<UTC-timestamp>'
   if (Test-Path -LiteralPath $backupRoot) { throw 'Choose a new backup directory.' }
   $backupData = Join-Path $backupRoot 'data'
   $metadata = Join-Path $backupRoot 'metadata'
   New-Item -ItemType Directory -Path $backupData, $metadata | Out-Null
   & robocopy.exe $source $backupData /E /COPY:DAT /DCOPY:DAT /R:1 /W:1
   if ($LASTEXITCODE -ge 8) { throw 'Physical copy failed; do not use this backup.' }
   function Get-FileInventory([string]$root) {
       $prefix = [IO.Path]::GetFullPath($root).TrimEnd('\') + '\'
       Get-ChildItem -LiteralPath $root -File -Force -Recurse | ForEach-Object {
           [pscustomobject]@{
               Path = $_.FullName.Substring($prefix.Length)
               Size = $_.Length
               SHA256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash
           }
       }
   }
   $sourceInventory = @(Get-FileInventory $source | Sort-Object Path)
   $copyInventory = @(Get-FileInventory $backupData | Sort-Object Path)
   $sourceInventory | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $metadata 'source-manifest.csv')
   $copyInventory | Export-Csv -NoTypeInformation -LiteralPath (Join-Path $metadata 'copy-manifest.csv')
   $differences = Compare-Object $sourceInventory $copyInventory -Property Path, Size, SHA256
   if ($differences) { throw 'Backup inventory verification failed.' }
   ```

   Create a destination manifest using the same relative-path procedure, then
   compare both manifests by path, size, and hash. Keep manifests separately
   from the data and protect them from edits. This comparison proves that the
   current copy matches its source files; it does not prove that a historical
   backup was internally consistent or matches an older, unavailable manifest.
6. Record MongoDB server version, backup time in UTC, environment identity,
   replica-set/configuration details, file count, total bytes, and verification
   result. Do not put credentials, connection strings containing credentials,
   password hashes, tokens, or personal records in the manifest.
7. Restart the original service only after the copy and verification have
   completed. Confirm its original PID and port before returning the environment
   to use.

If the installed MongoDB cannot be stopped cleanly, or source and destination
inventories differ, stop and investigate. Do not overwrite, repair, or delete
the source data to make a copy succeed.

## Confidentiality, access, and retention

Treat physical backups, restored copies, and logs as confidential. Restrict
Windows ACLs to the database administrators who need access. Store backups on
an encrypted volume or other approved encrypted storage, keep at least one
protected copy separate from the workstation, and never place backups in Git,
the repository, an unprotected cloud folder, or a general-purpose shared drive.
Protect the configuration copy and manifest as well; sanitize configuration
before sharing it.

Define a retention schedule with the project/data owner, including the number
of generations, retention period, access review, and approved disposal process.
Do not let a script delete backups automatically. Retain a recovery copy until
the owner approves its disposal and the applicable academic/data-retention
requirements have been checked.

## Isolated physical recovery

### Preconditions

- Confirm backup provenance from historical records or logs. Match the source
  server version to a compatible target MongoDB release; the currently
  installed executable version alone is not proof of the backup's origin.
- Keep the original backup immutable. Restore only into a new, uniquely named
  data directory and a separate log directory outside the repository and all
  active MongoDB paths.
- Check that ports 27017, 27018, and 27019 are unused/owned by the expected
  instances as appropriate. Canonicalize paths and reject overlaps, junctions,
  symbolic links, or other reparse-point aliases between source, destination,
  active database paths, and the repository.
- Verify the copy against the source by relative path, size, and SHA-256 before
  starting MongoDB. Do not describe this as comparison to historical manifest
  hashes unless such a manifest actually exists.
- Verify the MongoDB and HMS integration-test Windows services and their
  original PIDs/listeners before and after starting the restore.

### Standalone maintenance mode

For the approved historical recovery rehearsal, the copy was opened as a
loopback-only standalone on port 27019. Standalone mode avoids joining the
restored data to the original replica set. Omit both `--replSet` and any
original `--config`/service configuration argument. Do not initiate or
reconfigure replica-set membership. A representative command is:

```powershell
$mongod = 'C:\Program Files\MongoDB\Server\9.0\bin\mongod.exe'
$restore = Join-Path $env:LOCALAPPDATA 'HMS-Mongo-Restores\<unique-restore>'
& $mongod --dbpath (Join-Path $restore 'data') --port 27019 `
  --bind_ip 127.0.0.1 --logpath (Join-Path $restore 'logs\mongod.log') `
  --logappend --setParameter disableLogicalSessionCacheRefresh=true `
  --setParameter ttlMonitorEnabled=false
```

Use a guarded launcher appropriate to the installed MongoDB version; the
example is not a substitute for its identity and path checks. The two
parameters disable logical-session cache refresh and TTL expiry on the
recovery copy. Disabling TTL is important because expired registration codes
must remain available for historical inspection. Never change the original
services' arguments to prepare a restore.

Before connecting a verification client, prove the exact process identity:
PID, executable path, process creation timestamp, exact `--dbpath`, port,
loopback bind, log path, standalone flags, and listener ownership. Recheck the
identity before graceful shutdown. Connect only to the explicit loopback
restore address and historical database name, with direct connection enabled.
Do not load the application's `.env`, use its `MONGO_URI`, run the API against
the restored copy, or invoke seed, provisioning, migration, index, or counter
commands. Standalone recovery does not support the application's transaction
readiness checks and is not a test of transaction-capable behavior.

Use read-only commands for inspection. A `validate` command without repair
options checks collection structure; it does not fix data. Keep output
aggregate and sanitized: do not emit student names, registration numbers,
emails, payment details, credentials, or password hashes in reports.

### Graceful shutdown

Only request shutdown after revalidating the process identity and confirming
that the verified PID owns the loopback listener on port 27019. Use the
MongoDB driver's supported `shutdown` command against that exact instance,
then wait a bounded period for that PID and listener to disappear. Never kill
an unidentified or unverified MongoDB process. If shutdown cannot be proven
safe, do not force termination; report the retained PID and log path for manual
review. Keep the restored data and logs after the rehearsal.

When invoking a multiline Node.js client from PowerShell, pipe it through
standard input with spaces around the call operator, for example:

```powershell
$shutdownCode | & node -
if ($LASTEXITCODE -ne 0) { throw 'Graceful shutdown command failed.' }
```

The invocation `$shutdownCode|&node-` is parsed as a command named `node-`,
not as `node` reading standard input. Preserve the Node exit-code check and do
not interpret an invocation failure as a successful shutdown.

### Windows service and CIM diagnostics

Windows CIM access may be denied in a restricted or non-elevated PowerShell
session. When that happens, do not treat missing CIM output as proof that a
process or service is absent. Use an authorized elevated session and verify
service state with `Get-Service` or `sc.exe query`, service configuration with
`sc.exe qc`, and listeners with `netstat -ano`. Correlate the reported service
PID with the listener and executable using an authorized process inspection
method. If exact ownership cannot be established, stop without connecting or
signaling a process. Never infer ownership from a port number alone.

## Verified recovery rehearsal

The following results were recorded for the physical backup
`pre-reconciliation-20261206-015913`, identified as MongoDB 9.0.8 from
historical provenance evidence. The restored copy was inspected on loopback
port 27019 as a standalone. Ninety-five copied data files passed relative-path,
size, and SHA-256 source-to-copy verification.

| Collection | Verified documents |
| --- | ---: |
| `students` | 3 |
| `rooms` | 8 |
| `payments` | 9 |
| `users` | 5 |
| `maintenancetickets` | 8 |
| `checkinrecords` | 2 |
| `registrationcodes` | 3 |
| `activities` | 29 |
| `identifiercounters` | 2 |
| **Total** | **69** |

All eight required unique indexes passed readiness-compatible checks:
`User.email`, sparse unique `User.studentId`, `RegistrationCode.codeHash`,
`Student.email`, `Student.registrationNumber`, `Room.number`,
`Payment.transactionId`, and `MaintenanceTicket.ticketId`. Payment counter
sequence 1 met its minimum required sequence 1; Maintenance sequence 3 met
its minimum required sequence 3. All nine collections passed non-repairing
MongoDB validation.

The recovery point predates room reconciliation. Inspection confirmed seven
unmatched historical Room occupant snapshots and two Students assigned to the
missing room `h-7/46`. Of nine historical payments, eight lacked a canonical
`studentId` link and one had a link. These findings were reported and not
repaired. The restored PID 32188 shut down cleanly; independent verification
confirmed port 27019 no longer listened. The original MongoDB and
`HMSMongoTest` services remained running with unchanged PIDs on ports 27017
and 27018. Restored files and logs were retained.

### Rehearsal limitations

- Historical manifest hashes were unavailable. The 95-file hashes prove
  source-to-copy equality at copy time, not equality to a historical manifest
  or the consistency of the historical snapshot before copying.
- Standalone recovery verifies that the physical copy can be opened and
  inspected. It does not demonstrate replica-set recovery, sharded recovery,
  transaction support, or application startup against that copy.
- Matching collection counts and index definitions do not prove exact
  historical record equality. Counts are a coarse comparison, not a substitute
  for an independently protected logical manifest.
- `mongodump` and `mongorestore` were unavailable during this rehearsal; no
  logical backup/restore test was performed.

For future resilience, prepare encrypted logical backups with `mongodump`,
store independently protected manifests and version/configuration metadata,
define owner-approved retention and access policies, and perform periodic
isolated recovery drills. Keep physical and logical backup procedures
separate, and test them against disposable destinations before relying on
either for recovery.

## Related deployment requirements

The API requires a transaction-capable replica set or sharded deployment,
eight required unique indexes, and valid non-lagging identifier counters
before it listens. See [DEPLOYMENT.md](DEPLOYMENT.md),
[backend/COUNTER_INITIALIZATION.md](backend/COUNTER_INITIALIZATION.md), and
[backend/INTEGRATION_TESTING.md](backend/INTEGRATION_TESTING.md). A historical
standalone restore is for read-only maintenance inspection and must never be
used as the application's database.
