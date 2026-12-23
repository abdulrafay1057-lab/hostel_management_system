'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const scriptPath = path.join(__dirname, '..', 'scripts', 'backupAcademicDemo.ps1');
const script = fs.readFileSync(scriptPath, 'utf8');

test('backup script pins the exact academic demo Atlas database and topology', () => {
    assert.match(script, /\$Database = 'hms_academic_demo'/);
    assert.match(script, /\$AtlasHost = 'qau-hms-cluster\.jymgmam\.mongodb\.net'/);
    assert.match(script, /\$ReplicaSet = 'atlas-12trs6-shard-0'/);
    assert.equal((script.match(/ac-pxrlltj-shard-00-0[012]\.jymgmam\.mongodb\.net:27017/g) || []).length, 6);
    assert.match(script, /authSource=admin&replicaSet=atlas-12trs6-shard-0&retryWrites=true&tls=true&w=majority/);
    assert.doesNotMatch(script, /hms_demo_v2|MONGO_URI\b/i);
    assert.match(script, /directConnection\|tlsAllowInvalid\|sslAllowInvalid/i);
});

test('credentials are masked, kept out of process arguments, and temporary config is removed in finally', () => {
    assert.match(script, /Read-Host[^\r\n]*-AsSecureString/);
    assert.match(script, /dumpInfo\.Arguments = '--config=/);
    assert.doesNotMatch(script, /dumpInfo\.Arguments[^\r\n]*(password|\$uri)/i);
    assert.match(script, /HMS_ACADEMIC_DEMO_BACKUP_URI = \$Uri/);
    assert.match(script, /finally\s*\{[\s\S]*Remove-Item -LiteralPath \$tempRoot -Recurse -Force/);
});

test('database archive uses binary stream encryption and never writes a plaintext dump', () => {
    assert.match(script, /--archive --gzip/);
    assert.match(script, /StandardOutput\.BaseStream\.CopyTo\(\$ageProcess\.StandardInput\.BaseStream\)/);
    assert.match(script, /-p -o/);
    assert.doesNotMatch(script, /mongodump[^\r\n]*(\.bson|\.dump|--out=)/i);
    assert.match(script, /StandardOutput\.BaseStream\.CopyTo\(\[IO\.Stream\]::Null\)/);
});

test('manifest records truthful comparison, integrity evidence, ACLs and untested restore state', () => {
    for (const field of ['mongodumpExitCode', 'ageExitCode', 'authenticatedDecryptionExitCode', 'restoreTested = $false',
        'currentMatchesBaseline = $inventoryEqual', 'beforeInventorySha256', 'afterInventorySha256',
        'directoryAclOwner', 'fileAclOwner', 'aclPrincipals', 'sha256 = $archiveHash']) {
        assert.ok(script.includes(field), `missing manifest safeguard: ${field}`);
    }
    assert.match(script, /do not establish point-in-time consistency/i);
});

test('script requires a quiet window and rejects pre/post inventory changes', () => {
    assert.match(script, /QUIET-WINDOW/);
    assert.match(script, /WRITERS-QUIESCED/);
    assert.match(script, /before\.inventorySha256 -cne \$after\.inventorySha256/);
    assert.match(script, /database:\s*DATABASE/);
});

test('embedded inventory helper is syntactically valid and uses the existing MongoDB driver read-only', () => {
    const match = script.match(/function New-InventoryScript\s*\{\s*@'\r?\n([\s\S]*?)\r?\n'@\s*\}/);
    assert.ok(match, 'missing embedded inventory helper');
    assert.doesNotThrow(() => new vm.Script(match[1]));
    assert.match(match[1], /new MongoClient\(uri/);
    assert.match(match[1], /BSON\.serialize\(document\)/);
    assert.match(match[1], /\.find\(\{\}\)\.sort\(\{ _id: 1 \}\)/);
    assert.doesNotMatch(match[1], /insertOne|updateOne|deleteOne|dropDatabase|createCollection/);
});

test('embedded inventory helper rejects an unapproved URI before constructing a client', () => {
    const match = script.match(/function New-InventoryScript\s*\{\s*@'\r?\n([\s\S]*?)\r?\n'@\s*\}/);
    assert.ok(match);
    const result = spawnSync(process.execPath, ['-e', match[1]], {
        encoding: 'utf8',
        env: { ...process.env, HMS_BACKUP_REPO_ROOT: path.resolve(__dirname, '..', '..'),
            HMS_ACADEMIC_DEMO_BACKUP_URI: 'mongodb://127.0.0.1:27017/other' }
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /"stage":"helper-initialization"/);
});

test('preflight diagnostics expose only fixed stages and safe error categories', () => {
    const match = script.match(/function New-InventoryScript\s*\{\s*@'\r?\n([\s\S]*?)\r?\n'@\s*\}/);
    assert.ok(match);
    assert.match(match[1], /stage = 'connect'/);
    for (const stage of ['database-identity', 'topology', 'list-collections', 'read-inventory']) {
        assert.ok(match[1].includes(`stage = '${stage}'`));
    }
    assert.doesNotMatch(match[1], /console\.|error\.message|error\.stack|stderr\.write\(uri/);
    assert.match(script, /if \(!\$PreflightOnly\)\s*\{\s*\[IO\.File\]::WriteAllText\(\$configPath/);
    assert.match(script, /Temporary credential cleanup could not be verified/);
});
