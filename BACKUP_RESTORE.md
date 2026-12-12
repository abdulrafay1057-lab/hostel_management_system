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

## Encrypted logical backup of `hms_demo_v2`

This is a database-scoped alternative for `hms_demo_v2`; it does not replace
the physical data-directory procedure above. It backs up the named database's
collections, metadata, options, and indexes, but not MongoDB users/roles stored
in `admin`, replica-set configuration, server configuration, or any other
database. MongoDB documents that `mongodump --archive` without a filename
writes the binary archive to standard output and `--gzip` compresses that
stream. See the official [`mongodump` reference](https://www.mongodb.com/docs/database-tools/mongodump/).

### Preconditions and key custody

- Use a verified, MongoDB-signed Database Tools installation compatible with
  the source server. Check both `mongodump --version` and
  `mongorestore --version`; do not install from mirrors. MongoDB documents
  Windows MSI Authenticode verification in its
  [package verification guide](https://www.mongodb.com/docs/database-tools/verify/windows/).
- Use a verified `age` executable and either (a) a public recipient from the
  designated recovery key custodian, or (b) the interactive passphrase mode
  below when the owner keeps the passphrase locally. For recipient mode, keep
  the matching private identity outside the backup directory and repository,
  protected by a restricted Windows ACL, and retain a separately protected
  recovery copy. Verify that the custodian can recover the identity before
  relying on the recipient. Do not put a passphrase, private identity, or
  password in command history, command-line arguments, manifests, or logs.
  Never generate a permanent backup key as part of the backup run.
- In the PowerShell 5.1 synthetic test for this procedure, `age-keygen` emitted
  a “world-readable” warning even though the temporary identity's Windows ACL
  allowed only the current user, `SYSTEM`, and Administrators. The warning's
  Windows ACL meaning has not been resolved. Do not dismiss it or generate a
  permanent backup identity until the key file's effective ACL and this tool
  warning have been independently reconciled.
- For this target, accept only the exact URI
  `mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs`. Reject
  alternate hosts, ports, database names, credentials, and URI options. Do not
  use `MONGO_URI` as a fallback.
- Stop or quiesce the verified HMS backend and every other writer or scheduled
  job for the entire dump. Confirm no write operation is in progress and keep
  writes quiesced until `mongodump` exits successfully. This procedure omits
  `--oplog`: MongoDB documents that a dump without oplog capture is not a
  point-in-time snapshot if writes occur during the dump. Do not add
  `--oplog` to this database-only command; MongoDB requires a full replica-set
  dump for that option.
- Create a new, timestamped destination directory outside the repository and
  all MongoDB data paths. Place it only on approved encrypted storage. Apply
  and inspect an ACL that grants access only to the intended backup operator,
  `SYSTEM`, and local Administrators. Do not reuse a directory with unknown
  contents or permissions.

### Binary-safe PowerShell 5.1 streaming

Do not use a PowerShell native pipeline (`mongodump | age`) for binary data:
Windows PowerShell 5.1 can decode and re-encode native process output. Use
`.NET Process` standard streams and copy `StandardOutput.BaseStream` directly
to `age.StandardInput.BaseStream`. Drain both processes' standard-error streams
asynchronously and check each process's own exit code. The following is the
required invocation pattern; set executable paths, the already-existing
dedicated destination, and the public recipient-file path only after the
preconditions above have been verified. The recipient file contains public
keys only.

```powershell
$ErrorActionPreference = 'Stop'
$approvedUri = 'mongodb://127.0.0.1:27018/hms_demo_v2?replicaSet=hmsTestRs'
$uri = $env:HMS_DEMO_V2_BACKUP_URI
if ($uri -cne $approvedUri) { throw 'Refusing a non-approved backup target.' }

$mongodump = (Get-Command mongodump.exe -ErrorAction Stop).Source
$age = (Get-Command age.exe -ErrorAction Stop).Source
$recipientFile = 'C:\protected-config\hms-backup-recipients.txt'
$backupDirectory = 'D:\HMS-Encrypted-Backups\hms-demo-v2-<UTC-timestamp>'
if (!(Test-Path -LiteralPath $backupDirectory -PathType Container)) {
    throw 'Create and verify the new restricted, approved encrypted destination first.'
}
$finalArchive = Join-Path $backupDirectory 'hms_demo_v2.archive.gz.age'
$partialArchive = "$finalArchive.partial"
if ((Test-Path -LiteralPath $finalArchive) -or (Test-Path -LiteralPath $partialArchive)) {
    throw 'Choose a new unique archive name; existing files are never overwritten.'
}
if ((Get-Content -LiteralPath $recipientFile -Raw) -notmatch '(?m)^age1[0-9a-z]+\s*$') {
    throw 'The public age recipient file is missing or invalid.'
}

$dumpInfo = New-Object Diagnostics.ProcessStartInfo
$dumpInfo.FileName = $mongodump
$dumpInfo.Arguments = '--uri="' + $uri + '" --db=hms_demo_v2 --archive --gzip'
$dumpInfo.UseShellExecute = $false
$dumpInfo.CreateNoWindow = $true
$dumpInfo.RedirectStandardOutput = $true
$dumpInfo.RedirectStandardError = $true

$ageInfo = New-Object Diagnostics.ProcessStartInfo
$ageInfo.FileName = $age
$ageInfo.Arguments = '-R "' + $recipientFile + '" -o "' + $partialArchive + '"'
$ageInfo.UseShellExecute = $false
$ageInfo.CreateNoWindow = $true
$ageInfo.RedirectStandardInput = $true
$ageInfo.RedirectStandardError = $true

$dumpProcess = New-Object Diagnostics.Process
$dumpProcess.StartInfo = $dumpInfo
$ageProcess = New-Object Diagnostics.Process
$ageProcess.StartInfo = $ageInfo
if (!$dumpProcess.Start()) { throw 'mongodump did not start.' }
if (!$ageProcess.Start()) {
    if (!$dumpProcess.HasExited) { $dumpProcess.Kill() }
    $dumpProcess.WaitForExit()
    throw 'age did not start; the exact mongodump child process was stopped.'
}
$dumpErrorTask = $dumpProcess.StandardError.ReadToEndAsync()
$ageErrorTask = $ageProcess.StandardError.ReadToEndAsync()
$pipeFailure = $null
try {
    $dumpProcess.StandardOutput.BaseStream.CopyTo($ageProcess.StandardInput.BaseStream)
} catch {
    $pipeFailure = $_.Exception
    if (!$dumpProcess.HasExited) { $dumpProcess.Kill() }
    if (!$ageProcess.HasExited) { $ageProcess.Kill() }
} finally {
    $ageProcess.StandardInput.Close()
}
$dumpProcess.WaitForExit()
$ageProcess.WaitForExit()
$dumpExitCode = $dumpProcess.ExitCode
$ageExitCode = $ageProcess.ExitCode
$dumpError = $dumpErrorTask.GetAwaiter().GetResult()
$ageError = $ageErrorTask.GetAwaiter().GetResult()
if ($pipeFailure -or $dumpExitCode -ne 0 -or $ageExitCode -ne 0) {
    throw "Encrypted dump failed (mongodump=$dumpExitCode, age=$ageExitCode). Keep the partial file marked invalid; do not report a backup. Review stderr locally without publishing it."
}
if (!(Test-Path -LiteralPath $partialArchive) -or (Get-Item -LiteralPath $partialArchive).Length -le 0) {
    throw 'The encrypted archive is missing or empty.'
}
$partialHash = (Get-FileHash -LiteralPath $partialArchive -Algorithm SHA256).Hash
Move-Item -LiteralPath $partialArchive -Destination $finalArchive -NoClobber
$archiveSize = (Get-Item -LiteralPath $finalArchive).Length
$archiveHash = (Get-FileHash -LiteralPath $finalArchive -Algorithm SHA256).Hash
if ($archiveHash -ne $partialHash) { throw 'The moved encrypted archive hash changed.' }
"Encrypted archive created; mongodump exit=$dumpExitCode; age exit=$ageExitCode; bytes=$archiveSize; SHA256=$archiveHash"
```

`BaseStream.CopyTo` is binary-safe; PowerShell text pipelines are not used.
Never treat a `.partial` file as a backup. The example intentionally captures
stderr without printing it because tool diagnostics may contain environment
details. Record the exact target, UTC timestamp, tool versions, archive size,
SHA-256, and the two native exit codes in a protected manifest. Hash the final
encrypted archive again after it has been moved. A matching hash proves the
file has not changed since hashing; it does not prove restorability.

### Owner-controlled passphrase mode

The same direct `BaseStream` byte-copy method is supported with `age` passphrase
mode when a designated owner retains the passphrase. Run from an interactive,
owner-controlled PowerShell console so `age -p -o <unique-file>.partial` can
prompt locally. Do not pass the passphrase as an argument, environment
variable, redirected input, script literal, or logged value. The only stream
redirected to `age` standard input is the binary `mongodump --archive --gzip`
output. Keep the `age` prompt attached to the local console; do not capture or
publish prompt/error output. Check both native exit codes, reject any partial
archive on failure, then hash and rename the completed ciphertext without
overwriting an existing file. Restrict the destination directory and archive
ACL to the backup operator, `SYSTEM`, and local Administrators, and protect the
manifest with the same ACL. Retain the passphrase using the owner's approved
private custody method; never place it in the backup directory or repository.

For verification, the owner enters the passphrase again at the local `age`
decryption prompt and streams decrypted bytes directly to a discard sink. A
successful authentication and decryption proves the archive can be opened with
that passphrase; it is not an isolated restore test. Record who performed that
check and its exit status, without recording the passphrase. File-level age
encryption protects the archive contents, but does not encrypt other files on
the destination volume. If policy requires encrypted storage media, the
destination must independently meet that requirement; a file ACL or encrypted
archive is not evidence that the volume is encrypted.

The owner-reported passphrase backup completed on 2026-12-11 used the
PowerShell 5.1 binary-safe stream, reported `mongodump`, `age`, and authenticated
decryption exit codes of zero. The archive's size, SHA-256, and restricted ACLs
were independently verified and recorded in its protected manifest. Its
manifest records that restore recovery has not been tested. These results
apply only to the specific archive identified in that manifest, not to other
backups.

### Scoped demo storage exception

For the single local `hms_demo_v2` completed-state index-preparation activity,
the owner explicitly approved the verified age-encrypted archive with its
restricted ACL as the backup prerequisite even though volume encryption was
not verified. This exception is limited to that fictional demo and additive
required-index preparation; it does not change the encrypted-storage
requirement for development, integration, production, physical backups, or any
other demo operation. The archive remains file-level encrypted ciphertext,
and its successful decryption check is not a restore test. The migration guard
requires the exact verified manifest hash and an explicit
`--demo-file-encryption-exception-confirmed` flag.

For I.4.4, the owner-confirmed final acceptance revalidated the approved
`hms_demo_v2` archive and manifest checksums and the prior authenticated
decryption result before guarded AuthSession index preparation. No new backup
was created for that step, and the archive was not restored. The scoped
exception does not establish restore recoverability or change backup policy
for any other target.

### Hosted academic demo encrypted backup

`backend/scripts/backupAcademicDemo.ps1` is a PowerShell 5.1 procedure pinned to
the approved Atlas `hms_academic_demo` cluster and database. Run it from an
interactive Windows PowerShell 5.1 console during an owner-approved quiet
maintenance window, after confirming application traffic and all writers are
quiesced:

```powershell
powershell.exe -NoProfile -File .\backend\scripts\backupAcademicDemo.ps1
```

It prompts for the Atlas username and password using masked secure input,
creates a temporary YAML connection file under a restricted ACL outside the
repository, passes only that file path to `mongodump --config`, and removes
temporary files in `finally`. The compressed archive streams directly from
`mongodump` to `age` through .NET process streams; no plaintext dump is staged.
The owner enters the encryption passphrase at the local `age` prompt. The
script verifies native exit codes, archive size and SHA-256, restricted ACLs,
and authenticated decryption to a discard stream. It records a protected
manifest with no credentials or record contents and `restoreTested: false`.

Read-only pre/post inventories use the repository's MongoDB driver and record
only collection counts and BSON fingerprints. Equal inventories show that
observed records matched before and after the dump; they do not establish
point-in-time consistency. A quiet maintenance window and writer quiescence
remain mandatory. The script does not restore data. Restore verification is a
separate operation requiring separate authorization and an isolated,
protected destination; successful decryption is not restore evidence.

### Authenticated restore verification

An archive restore is a separate database-writing operation and requires its
own explicit authorization, isolated loopback target, unused port, separate
data directory, and protected logs. Never restore into `hms_demo_v2` or any
operational database. Use the age identity in the protected key store and
stream `age` standard output directly from its `BaseStream` into
`mongorestore` standard input using the same `.NET Process` pattern. Run
`mongorestore --archive --gzip --nsInclude='hms_demo_v2.*'` with approved
namespace remapping to a newly authorized restore database; do not use
`--drop`. MongoDB documents archive-from-stdin and namespace remapping in the
[`mongorestore` reference](https://www.mongodb.com/docs/database-tools/mongorestore/).
Check both native exit codes and inspect restored counts, indexes, counters,
metadata, and readiness without repairing records. Keep the restored copy
isolated until verification and approved cleanup. Successful authenticated
decryption and a clean isolated restore are separate evidence from the backup
SHA-256 check.

Retain ciphertext, manifest, and recovery key material under the approved
retention and access policy. Never delete an older backup automatically.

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
