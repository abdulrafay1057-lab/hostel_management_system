param([switch]$PreflightOnly)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

# Database-scoped backup for the one approved hosted academic demo.
# This script requires an interactive Windows PowerShell 5.1 console.
$Database = 'hms_academic_demo'
$AtlasHost = 'qau-hms-cluster.jymgmam.mongodb.net'
$ReplicaSet = 'atlas-12trs6-shard-0'
$Seeds = @(
    'ac-pxrlltj-shard-00-00.jymgmam.mongodb.net:27017',
    'ac-pxrlltj-shard-00-01.jymgmam.mongodb.net:27017',
    'ac-pxrlltj-shard-00-02.jymgmam.mongodb.net:27017'
)
$AllowedPrincipals = @('NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')
$ArchiveEncryption = 'age passphrase'

function ConvertFrom-SecureStringValue {
    param([Parameter(Mandatory = $true)][Security.SecureString]$Value)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

function Invoke-CapturedProcess {
    param(
        [Parameter(Mandatory = $true)][Diagnostics.ProcessStartInfo]$StartInfo,
        [hashtable]$Environment = @{}
    )
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $StartInfo
    foreach ($entry in $Environment.GetEnumerator()) {
        $process.StartInfo.EnvironmentVariables[$entry.Key] = $entry.Value
    }
    if (!$process.Start()) { throw 'A required local verification process did not start.' }
    $stdoutTask = $process.StandardOutput.ReadToEndAsync()
    $stderrTask = $process.StandardError.ReadToEndAsync()
    $process.WaitForExit()
    [pscustomobject]@{
        ExitCode = $process.ExitCode
        StdOut = $stdoutTask.GetAwaiter().GetResult()
        StdErr = $stderrTask.GetAwaiter().GetResult()
    }
}

function Set-RestrictedAcl {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][bool]$Directory)
    $operatorSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $icacls = (Get-Command icacls.exe -ErrorAction Stop).Source
    $flags = if ($Directory) { @('/inheritance:r', '/grant:r', "*$operatorSid`:(OI)(CI)F", '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F') }
        else { @('/inheritance:r', '/grant:r', "*$operatorSid`:F", '*S-1-5-18:F', '*S-1-5-32-544:F') }
    & $icacls $Path @flags *> $null
    if ($LASTEXITCODE -ne 0) { throw 'Could not apply the restricted backup ACL.' }
    Assert-RestrictedAcl -Path $Path
}

function Assert-RestrictedAcl {
    param([Parameter(Mandatory = $true)][string]$Path)
    $acl = Get-Acl -LiteralPath $Path
    if (!$env:USERDOMAIN -or !$env:USERNAME) { throw 'The current Windows domain and username must be available for manifest validation.' }
    $operator = "$($env:USERDOMAIN)\$($env:USERNAME)"
    if ($operator -ne [Security.Principal.WindowsIdentity]::GetCurrent().Name) {
        throw 'Windows identity and initializer manifest principal do not match.'
    }
    $allowed = @($operator, 'NT AUTHORITY\SYSTEM', 'BUILTIN\Administrators')
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.NTAccount]))
    foreach ($rule in $rules) {
        if (($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow) -or
            ($allowed -notcontains $rule.IdentityReference.Value)) {
            throw 'The backup path has an unexpected ACL entry.'
        }
    }
    foreach ($principal in $allowed) {
        if (-not ($rules | Where-Object { $_.IdentityReference.Value -eq $principal })) {
            throw 'The backup path is missing an approved ACL principal.'
        }
    }
    return $acl
}

function Assert-ExactTargetUri {
    param([Parameter(Mandatory = $true)][string]$Uri)
    $escapedSeeds = ($Seeds | ForEach-Object { [regex]::Escape($_) }) -join ','
    $pattern = '^mongodb://[^/@:]+:[^/@]+@' + $escapedSeeds + '/hms_academic_demo\?authSource=admin&replicaSet=atlas-12trs6-shard-0&retryWrites=true&tls=true&w=majority$'
    if ($Uri -notmatch $pattern -or $Uri -match '(?i)directConnection|tlsAllowInvalid|sslAllowInvalid') {
        throw 'Refusing a URI outside the exact approved Atlas target and TLS options.'
    }
}

function New-InventoryScript {
    @'
'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const mongoose = require(path.join(process.env.HMS_BACKUP_REPO_ROOT, 'node_modules', 'mongoose'));
const DATABASE = 'hms_academic_demo';
const REPLICA_SET = 'atlas-12trs6-shard-0';
const HOSTS = [
  'ac-pxrlltj-shard-00-00.jymgmam.mongodb.net:27017',
  'ac-pxrlltj-shard-00-01.jymgmam.mongodb.net:27017',
  'ac-pxrlltj-shard-00-02.jymgmam.mongodb.net:27017'
].sort();

(async () => {
  const uri = process.env.HMS_ACADEMIC_DEMO_BACKUP_URI;
  const target = /^mongodb:\/\/[^/@:]+:[^/@]+@([^/]+)\/hms_academic_demo\?authSource=admin&replicaSet=atlas-12trs6-shard-0&retryWrites=true&tls=true&w=majority$/;
  const match = target.exec(uri || '');
  if (!match || match[1].split(',').sort().join(',') !== HOSTS.join(',')) throw new Error('Target rejected.');
  const { MongoClient, BSON } = mongoose.mongo;
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15000, connectTimeoutMS: 10000,
    socketTimeoutMS: 30000 });
  let stage = 'connect';
  try {
    await client.connect();
    stage = 'database-identity';
    const db = client.db(DATABASE);
    if (db.databaseName !== DATABASE) throw new Error('Database identity rejected.');
    stage = 'topology';
    const hello = await db.admin().command({ hello: 1 });
    if (hello.setName !== REPLICA_SET || hello.isWritablePrimary !== true) throw new Error('Topology rejected.');
    stage = 'list-collections';
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
      .filter((item) => !item.name.startsWith('system.')).map((item) => item.name).sort();
    const inventory = [];
    let documentCount = 0;
    for (const name of collections) {
      stage = 'read-inventory';
      const hash = crypto.createHash('sha256');
      let count = 0;
      const cursor = db.collection(name).find({}).sort({ _id: 1 });
      for await (const document of cursor) { hash.update(BSON.serialize(document)); count += 1; }
      inventory.push({ name, count, sha256: hash.digest('hex') });
      documentCount += count;
    }
    const canonical = JSON.stringify(inventory);
    process.stdout.write(JSON.stringify({ database: DATABASE, replicaSet: REPLICA_SET,
      collections: inventory, documentCount,
      inventorySha256: crypto.createHash('sha256').update(canonical).digest('hex') }));
  } catch (error) {
    // Never emit driver messages, stack traces, host details or document data.
    const code = Number.isSafeInteger(error?.code) ? error.code : null;
    const type = ['MongoServerError', 'MongoServerSelectionError', 'MongoNetworkError',
      'MongoParseError', 'MongoServerClosedError'].includes(error?.name) ? error.name : 'OtherError';
    const reason = code === 18 ? 'authentication' : code === 13 ? 'authorization'
      : error?.name === 'MongoServerSelectionError' ? 'selection-or-TLS'
      : error?.name === 'MongoNetworkError' ? 'network-or-TLS' : 'check-stage';
    process.stderr.write(JSON.stringify({ stage, type, code, reason }));
    process.exitCode = 1;
  } finally { await client.close(); }
})().catch(() => { process.stderr.write('{"stage":"helper-initialization"}'); process.exitCode = 1; });
'@
}

function Get-ReadOnlyInventory {
    param([Parameter(Mandatory = $true)][string]$Node, [Parameter(Mandatory = $true)][string]$ScriptPath,
        [Parameter(Mandatory = $true)][string]$Uri, [Parameter(Mandatory = $true)][string]$RepoRoot)
    $info = New-Object Diagnostics.ProcessStartInfo
    $info.FileName = $Node
    $info.Arguments = '"' + $ScriptPath + '"'
    $info.WorkingDirectory = $RepoRoot
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $result = Invoke-CapturedProcess -StartInfo $info -Environment @{
        HMS_ACADEMIC_DEMO_BACKUP_URI = $Uri
        HMS_BACKUP_REPO_ROOT = $RepoRoot
    }
    if ($result.ExitCode -ne 0) {
        $diagnostic = 'helper-initialization-or-unclassified'
        try {
            $details = $result.StdErr | ConvertFrom-Json -ErrorAction Stop
            if ($details.stage -in @('connect', 'database-identity', 'topology', 'list-collections', 'read-inventory', 'helper-initialization')) {
                $diagnostic = [string]$details.stage
                if ($details.PSObject.Properties['reason'] -and $details.reason -in @('authentication', 'authorization', 'selection-or-TLS', 'network-or-TLS', 'check-stage')) {
                    $diagnostic += '/' + $details.reason
                }
                if ($details.PSObject.Properties['code'] -and $details.code -in @(13, 18)) { $diagnostic += '/' + $details.code }
            }
        } catch {}
        throw "Read-only preflight failed at $diagnostic; no dump was started."
    }
    try { $inventory = $result.StdOut | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'The read-only inventory returned invalid output; no dump was started.' }
    if (($inventory.database -ne $Database) -or ($inventory.replicaSet -ne $ReplicaSet) -or
        ($inventory.inventorySha256 -notmatch '^[a-f0-9]{64}$')) {
        throw 'The read-only inventory did not confirm the exact approved target.'
    }
    return $inventory
}

$tempRoot = $null
$backupDirectory = $null
$uri = $null
$usernamePlain = $null
$passwordPlain = $null
$secureUsername = $null
$securePassword = $null
$partialArchive = $null
$finalArchive = $null
$dumpProcess = $null
$ageProcess = $null

try {
    if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) {
        throw 'Run this procedure in Windows PowerShell 5.1.'
    }
    $repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
    $localRoot = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'HMS-Mongo-Backups'))
    $repoPrefix = $repoRoot.TrimEnd('\') + '\'
    if ($localRoot.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The backup destination must be outside the repository.'
    }

    $mongodump = (Get-Command mongodump.exe -ErrorAction Stop).Source
    $age = (Get-Command age.exe -ErrorAction Stop).Source
    $node = (Get-Command node.exe -ErrorAction Stop).Source
    $dumpVersion = (& $mongodump --version 2>$null | Select-Object -First 1)
    $dumpVersionExitCode = $LASTEXITCODE
    $ageVersion = (& $age --version 2>$null | Select-Object -First 1)
    $ageVersionExitCode = $LASTEXITCODE
    if (($dumpVersionExitCode -ne 0) -or ($ageVersionExitCode -ne 0) -or
        ($dumpVersion -notmatch 'mongodump version:') -or ($ageVersion -ne 'v1.4.0')) {
        throw 'Required verified local MongoDB Tools or age version check failed.'
    }

    $targetConfirmation = Read-Host 'Type exactly ACADEMIC_DEMO:hms_academic_demo:qau-hms-cluster.jymgmam.mongodb.net'
    if ($targetConfirmation -cne 'ACADEMIC_DEMO:hms_academic_demo:qau-hms-cluster.jymgmam.mongodb.net') {
        throw 'Exact Atlas target confirmation did not match.'
    }
    if ((Read-Host 'Type WRITERS-QUIESCED after confirming application traffic and all writers are stopped') -cne 'WRITERS-QUIESCED') {
        throw 'Writer quiescence was not confirmed.'
    }
    if ((Read-Host 'Type QUIET-WINDOW after confirming a quiet maintenance window for the full backup') -cne 'QUIET-WINDOW') {
        throw 'Quiet maintenance window was not confirmed.'
    }
    if ((Read-Host 'Type BACKUP-SCOPE:hms_academic_demo after confirming the database-only backup scope') -cne 'BACKUP-SCOPE:hms_academic_demo') {
        throw 'Backup scope confirmation did not match.'
    }

    $secureUsername = Read-Host 'Enter the approved least-privilege Atlas backup username (masked)' -AsSecureString
    $securePassword = Read-Host 'Enter its password (masked)' -AsSecureString
    $usernamePlain = ConvertFrom-SecureStringValue $secureUsername
    $passwordPlain = ConvertFrom-SecureStringValue $securePassword
    $encodedUser = [Uri]::EscapeDataString($usernamePlain)
    $encodedPassword = [Uri]::EscapeDataString($passwordPlain)
    $uri = 'mongodb://' + $encodedUser + ':' + $encodedPassword + '@' + ($Seeds -join ',') + '/hms_academic_demo?authSource=admin&replicaSet=atlas-12trs6-shard-0&retryWrites=true&tls=true&w=majority'
    Assert-ExactTargetUri $uri

    if (!$PreflightOnly) {
        if (!(Test-Path -LiteralPath $localRoot -PathType Container)) { New-Item -ItemType Directory -Path $localRoot | Out-Null }
        $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
        $backupDirectory = Join-Path $localRoot "hms_academic_demo-$stamp"
        if (Test-Path -LiteralPath $backupDirectory) { throw 'Timestamped backup destination already exists; do not overwrite it.' }
        New-Item -ItemType Directory -Path $backupDirectory | Out-Null
        Set-RestrictedAcl -Path $backupDirectory -Directory $true
    }

    $tempRoot = Join-Path $env:TEMP ('hms-academic-demo-backup-' + [Guid]::NewGuid().ToString('N'))
    if ([IO.Path]::GetFullPath($tempRoot).StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Temporary credential/config files must be outside the repository.'
    }
    New-Item -ItemType Directory -Path $tempRoot | Out-Null
    Set-RestrictedAcl -Path $tempRoot -Directory $true
    $configPath = Join-Path $tempRoot 'mongodump.yaml'
    $inventoryScriptPath = Join-Path $tempRoot 'read-only-inventory.js'
    $yamlUri = ConvertTo-Json -InputObject $uri -Compress
    $utf8NoBom = New-Object -TypeName System.Text.UTF8Encoding -ArgumentList $false
    if (!$PreflightOnly) {
        [IO.File]::WriteAllText($configPath, "uri: $yamlUri`r`n", $utf8NoBom)
        Set-RestrictedAcl -Path $configPath -Directory $false
    }
    [IO.File]::WriteAllText($inventoryScriptPath, (New-InventoryScript), $utf8NoBom)
    Set-RestrictedAcl -Path $inventoryScriptPath -Directory $false

    $before = Get-ReadOnlyInventory -Node $node -ScriptPath $inventoryScriptPath -Uri $uri -RepoRoot $repoRoot
    if ($PreflightOnly) {
        [pscustomobject]@{
            Result = 'READ-ONLY PREFLIGHT PASSED; NO DUMP STARTED'
            Database = $before.database
            ReplicaSet = $before.replicaSet
            Collections = @($before.collections).Count
            Documents = $before.documentCount
        } | Format-List
        return
    }
    $beforeJson = ConvertTo-Json -InputObject $before -Depth 20 -Compress
    [IO.File]::WriteAllText((Join-Path $tempRoot 'before-inventory.json'), $beforeJson, $utf8NoBom)

    $finalArchive = Join-Path $backupDirectory "hms_academic_demo-$stamp.archive.gz.age"
    $partialArchive = "$finalArchive.partial"
    if ((Test-Path -LiteralPath $finalArchive) -or (Test-Path -LiteralPath $partialArchive)) {
        throw 'Archive destination already exists; no files will be overwritten.'
    }

    $dumpInfo = New-Object Diagnostics.ProcessStartInfo
    $dumpInfo.FileName = $mongodump
    $dumpInfo.Arguments = '--config="' + $configPath + '" --db=hms_academic_demo --archive --gzip'
    $dumpInfo.WorkingDirectory = $repoRoot
    $dumpInfo.UseShellExecute = $false
    $dumpInfo.CreateNoWindow = $false
    $dumpInfo.RedirectStandardOutput = $true
    $dumpInfo.RedirectStandardError = $true

    $ageInfo = New-Object Diagnostics.ProcessStartInfo
    $ageInfo.FileName = $age
    $ageInfo.Arguments = '-p -o "' + $partialArchive + '"'
    $ageInfo.WorkingDirectory = $repoRoot
    $ageInfo.UseShellExecute = $false
    $ageInfo.CreateNoWindow = $false
    $ageInfo.RedirectStandardInput = $true
    $ageInfo.RedirectStandardError = $false
    $ageInfo.RedirectStandardOutput = $false

    $dumpProcess = New-Object Diagnostics.Process
    $dumpProcess.StartInfo = $dumpInfo
    if (!$dumpProcess.Start()) { throw 'mongodump did not start.' }
    $dumpErrorTask = $dumpProcess.StandardError.ReadToEndAsync()
    $ageProcess = New-Object Diagnostics.Process
    $ageProcess.StartInfo = $ageInfo
    if (!$ageProcess.Start()) {
        if (!$dumpProcess.HasExited) { $dumpProcess.Kill() }
        $dumpProcess.WaitForExit()
        throw 'age did not start.'
    }
    $pipeFailure = $null
    try { $dumpProcess.StandardOutput.BaseStream.CopyTo($ageProcess.StandardInput.BaseStream) }
    catch {
        $pipeFailure = $_.Exception
        if (!$dumpProcess.HasExited) { $dumpProcess.Kill() }
        if (!$ageProcess.HasExited) { $ageProcess.Kill() }
    }
    finally { $ageProcess.StandardInput.Close() }
    $dumpProcess.WaitForExit()
    $ageProcess.WaitForExit()
    $dumpExitCode = $dumpProcess.ExitCode
    $ageExitCode = $ageProcess.ExitCode
    $dumpDiagnostic = $dumpErrorTask.GetAwaiter().GetResult()
    if ($pipeFailure -or $dumpExitCode -ne 0 -or $ageExitCode -ne 0) {
        throw "Encrypted dump failed (mongodump=$dumpExitCode, age=$ageExitCode). Do not use the partial archive; review diagnostics locally."
    }
    if (!(Test-Path -LiteralPath $partialArchive -PathType Leaf) -or (Get-Item -LiteralPath $partialArchive).Length -le 0) {
        throw 'Encrypted partial archive is missing or empty.'
    }
    [IO.File]::Move($partialArchive, $finalArchive)
    $archiveInfo = Get-Item -LiteralPath $finalArchive
    $archiveHash = (Get-FileHash -LiteralPath $finalArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    $archiveAcl = Assert-RestrictedAcl -Path $finalArchive
    $directoryAcl = Assert-RestrictedAcl -Path $backupDirectory

    # age prints its passphrase prompt to the inherited console; decrypted bytes
    # flow only to Stream.Null and are never written to disk.
    $decryptInfo = New-Object Diagnostics.ProcessStartInfo
    $decryptInfo.FileName = $age
    $decryptInfo.Arguments = '-d "' + $finalArchive + '"'
    $decryptInfo.UseShellExecute = $false
    $decryptInfo.CreateNoWindow = $false
    $decryptInfo.RedirectStandardInput = $false
    $decryptInfo.RedirectStandardOutput = $true
    $decryptInfo.RedirectStandardError = $false
    $decryptProcess = New-Object Diagnostics.Process
    $decryptProcess.StartInfo = $decryptInfo
    if (!$decryptProcess.Start()) { throw 'Authenticated decryption verification did not start.' }
    $decryptProcess.StandardOutput.BaseStream.CopyTo([IO.Stream]::Null)
    $decryptProcess.WaitForExit()
    $decryptExitCode = $decryptProcess.ExitCode
    if ($decryptExitCode -ne 0) { throw 'Authenticated decryption failed; archive is not verified.' }

    $after = Get-ReadOnlyInventory -Node $node -ScriptPath $inventoryScriptPath -Uri $uri -RepoRoot $repoRoot
    if (($before.inventorySha256 -cne $after.inventorySha256) -or
        ($before.documentCount -ne $after.documentCount) -or
        ((ConvertTo-Json $before.collections -Depth 20 -Compress) -cne (ConvertTo-Json $after.collections -Depth 20 -Compress))) {
        throw 'Pre/post document inventory differs. Do not claim baseline preservation or use the manifest for initialization.'
    }
    $inventoryEqual = $true
    $manifestPath = Join-Path $backupDirectory 'backup-manifest.json'
    $operator = "$($env:USERDOMAIN)\$($env:USERNAME)"
    $manifest = [ordered]@{
        createdAtUtc = [DateTime]::UtcNow.ToString('o')
        source = [ordered]@{ atlasHost = $AtlasHost; database = $Database; replicaSet = $ReplicaSet }
        baselineComparison = [ordered]@{
            currentMatchesBaseline = $inventoryEqual
            beforeInventorySha256 = $before.inventorySha256
            afterInventorySha256 = $after.inventorySha256
            beforeCollectionCount = @($before.collections).Count
            afterCollectionCount = @($after.collections).Count
            beforeDocumentCount = $before.documentCount
            afterDocumentCount = $after.documentCount
            collectionFingerprints = $before.collections
        }
        archive = [ordered]@{
            path = $finalArchive
            bytes = $archiveInfo.Length
            sha256 = $archiveHash
            encryption = $ArchiveEncryption
            mongodumpExitCode = $dumpExitCode
            ageExitCode = $ageExitCode
            authenticatedDecryptionExitCode = $decryptExitCode
            restoreTested = $false
            directoryAclOwner = $directoryAcl.Owner
            fileAclOwner = $archiveAcl.Owner
            aclPrincipals = @($operator) + $AllowedPrincipals
        }
        tools = [ordered]@{ mongodump = ([string]$dumpVersion).Trim(); age = ([string]$ageVersion).Trim() }
        consistencyNote = 'Quiet-window and writer-quiescence attestations were recorded. Matching pre/post inventories do not establish point-in-time consistency.'
    }
    $manifestJson = ConvertTo-Json -InputObject $manifest -Depth 30
    [IO.File]::WriteAllText($manifestPath, $manifestJson, $utf8NoBom)
    $manifestAcl = Assert-RestrictedAcl -Path $manifestPath
    $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $archiveHashAfter = (Get-FileHash -LiteralPath $finalArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($archiveHashAfter -cne $archiveHash -or (Get-Item -LiteralPath $finalArchive).Length -ne $archiveInfo.Length) {
        throw 'Final archive size or checksum changed after manifest creation.'
    }

    [pscustomobject]@{
        Result = 'VERIFIED ENCRYPTED BACKUP; RESTORE NOT TESTED'
        Target = "$AtlasHost/$Database"
        Archive = $finalArchive
        ArchiveBytes = $archiveInfo.Length
        ArchiveSha256 = $archiveHashAfter
        Manifest = $manifestPath
        ManifestSha256 = $manifestHash
        MongodumpExitCode = $dumpExitCode
        AgeExitCode = $ageExitCode
        AuthenticatedDecryptionExitCode = $decryptExitCode
        InventoryUnchanged = $inventoryEqual
        BeforeInventorySha256 = $before.inventorySha256
        AfterInventorySha256 = $after.inventorySha256
        RestoreTested = $false
        ManifestAclOwner = $manifestAcl.Owner
    } | Format-List
}
catch {
    if ($dumpProcess -and !$dumpProcess.HasExited) { try { $dumpProcess.Kill(); $dumpProcess.WaitForExit() } catch {} }
    if ($ageProcess -and !$ageProcess.HasExited) { try { $ageProcess.Kill(); $ageProcess.WaitForExit() } catch {} }
    if ($partialArchive -and (Test-Path -LiteralPath $partialArchive)) { Remove-Item -LiteralPath $partialArchive -Force -ErrorAction SilentlyContinue }
    throw
}
finally {
    $cleanupFailed = $false
    if ($tempRoot -and (Test-Path -LiteralPath $tempRoot)) {
        try {
            Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction Stop
            if (Test-Path -LiteralPath $tempRoot) { throw 'Temporary directory remains.' }
        } catch {
            Write-Warning 'Temporary credential directory cleanup failed. Remove the restricted hms-academic-demo-backup-* directory created by this run before continuing.'
            $cleanupFailed = $true
        }
    }
    Remove-Item Env:HMS_ACADEMIC_DEMO_BACKUP_URI -ErrorAction SilentlyContinue
    if ($secureUsername) { $secureUsername.Dispose() }
    if ($securePassword) { $securePassword.Dispose() }
    $usernamePlain = $null
    $passwordPlain = $null
    $uri = $null
    $encodedUser = $null
    $encodedPassword = $null
    $yamlUri = $null
    if ($cleanupFailed) { throw 'Temporary credential cleanup could not be verified.' }
}
