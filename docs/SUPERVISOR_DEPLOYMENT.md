# Supervisor enhancements deployment

The populated hosted demo needs 39 required indexes. Additions are
HostelService (hostelId, availability, category, _id) and ServiceRequest
(studentId, createdAt descending, _id descending), (serviceId, status,
createdAt descending, _id descending), and unique (studentId, serviceId)
for Pending, Approved and In Progress requests. No records are seeded.

Obtain owner approval, disable application traffic and quiesce all writers,
including remote instances and jobs. A local environment variable does not
stop deployed writers. Keep writers stopped through verification. Create a
fresh encrypted backup using `powershell.exe -NoProfile -File .\backend\scripts\backupAcademicDemo.ps1`
as described in BACKUP_RESTORE.md. Retain the passphrase privately. The guard
requires target-matched verified backup evidence less than 24 hours old.
Decryption does not establish restore recoverability.

From the repository in a dedicated PowerShell console, supply the approved
TLS URI via masked input. Use an authorized account with read and index creation
privileges on this database only. Independently verify the manifest checksum
and backup evidence before confirming:

```powershell
$env:NODE_ENV = 'test'
$env:APPLICATIONS_ENABLED = 'false'
$env:HMS_ACADEMIC_DEMO_ATLAS_HOST = 'qau-hms-cluster.jymgmam.mongodb.net'
$secret = Read-Host 'Approved Atlas TLS URI (masked)' -AsSecureString
$ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try { $env:HMS_ACADEMIC_DEMO_MIGRATION_URI = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr); $secret.Dispose() }
$env:HMS_ACADEMIC_DEMO_BACKUP_ROOT = Read-Host 'Restricted backup root'
$env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST = Read-Host 'Verified backup-manifest.json full path'
$env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256 = Read-Host 'Independently verified manifest SHA-256'
$confirm = @('--confirm-target=ACADEMIC_DEMO_SERVICE_INDEXES:hms_academic_demo',
  '--application-traffic-disabled-confirmed', '--all-writers-quiesced-confirmed', '--verified-backup-confirmed')
try {
  npm.cmd run prepare:academic-demo:service-indexes -- dry-run @confirm
  if ($LASTEXITCODE -ne 0) { throw 'Dry run failed. Do not apply.' }
  if ((Read-Host 'Type APPROVE-APPLY only after reviewing the plan and obtaining approval') -ceq 'APPROVE-APPLY') {
    npm.cmd run prepare:academic-demo:service-indexes -- apply @confirm --completed-state-index-preparation-confirmed
    if ($LASTEXITCODE -ne 0) { throw 'Apply failed. Keep writers stopped and inspect read-only.' }
  }
} finally {
  Remove-Item Env:HMS_ACADEMIC_DEMO_MIGRATION_URI -ErrorAction SilentlyContinue
  Remove-Item Env:HMS_ACADEMIC_DEMO_BACKUP_ROOT,Env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST,Env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256 -ErrorAction SilentlyContinue
}
```

Close the dedicated console after use. Dry run reports missing indexes without
writes. Apply permits compatible additive service indexes and automatic _id_
indexes on new service collections. It checks readiness and compares document
fingerprints, counters and existing indexes. DDL can partially complete.
On failure keep writers stopped, preserve the backup and run a read-only dry
run to inspect the remaining plan. Only matching backup documents and empty
new service collections are accepted. Obtain renewed approval before applying
the remaining plan. Never use the empty-database initializer here.

After successful verification, deploy the approved backend and frontend
revision to the existing Vercel projects, retain existing environment
secrets, verify health and authenticated role access, then reopen traffic.
Restricted Atlas ingress and populated-cloud restore testing remain outstanding.

The owner confirmed local browser acceptance of the supervisor enhancements.
This is owner-reported evidence. J.4.1/J.4.2 automated verification covers
the isolated integration environment, and J.4.3 local readiness is separate.
Hosted browser acceptance and populated-cloud restore verification remain
unverified at that checkpoint. No full regression was run for this deployment preparation.

### J.5.3 owner-reported Atlas preparation

The owner reports a successful fresh encrypted backup and guarded dry-run,
apply and post-check (all exit 0). Four approved Hostel Services indexes
were created, with 39/39 required indexes ready and zero missing. The
pre-apply document fingerprint was preserved and the apply reported zero
business-record writes. These are owner-reported cloud results and were not
independently verified in this documentation update. The encrypted backup
and authenticated decryption do not establish a tested restore. Hosted
browser acceptance was subsequently reported successful by the owner at J.6,
along with frontend and backend Vercel deployment. These reports are not
independent verification. Temporary unrestricted Atlas ingress and untested
backup restoration remain limitations.
