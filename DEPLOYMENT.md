# QAU HMS deployment guide

For the supervisor enhancements on the populated hosted demo, follow
[the guarded service-index preparation and deployment procedure](docs/SUPERVISOR_DEPLOYMENT.md).

This guide describes required configuration. It does not verify or claim that
any production host, TLS certificate, proxy, CSP, or HSTS configuration has
been deployed.

## Runtime and packages

Use Node.js 22 and npm. The repository is standardized on the root and
frontend `package-lock.json` files:

```powershell
npm ci
Push-Location frontend
npm ci
npm run build
Pop-Location
```

Run the API with `npm start`. Build the frontend from `frontend`; serve the
resulting `frontend/dist` directory as static files with SPA fallback to
`index.html`. Build-time `VITE_*` values are public browser configuration.
Set `VITE_API_BASE_URL` to the absolute HTTPS API URL, for example
`https://api.example.edu/api`, before `npm run build`. Relative paths are not
supported. Never place credentials, tokens, database URIs, or secrets in
frontend environment variables.

## Backend environment

Copy the sanitized root `.env.example` for local development. In production,
provide configuration through the hosting platform's protected environment
or secret manager. Required values are `JWT_SECRET` (at least 32 bytes) and
`MONGO_URI`. `NODE_ENV` must be `production`, `PORT` must be an integer from
1 through 65535, and `CORS_ORIGINS` must contain one or more explicit HTTPS
frontend origins separated by commas. Origins cannot include credentials,
paths, queries, fragments, wildcards, or empty entries. Development defaults
remain `NODE_ENV=development`, port 5000, and the two localhost CORS origins.
`REGISTRATION_CODE_TTL_HOURS` is optional and defaults to 24 (valid range
1–720). `TRUSTED_PROXY_CIDRS` is optional and unset by default; configure only
the exact proxy addresses or CIDR ranges that directly connect to the API.

The root `.env.example` uses a separate development database name and the
example replica-set name `hmsDevRs` on the conventional local MongoDB port.
Use it only with a local transaction-capable development replica set configured
for that name; it is not the isolated `hmsTestRs` integration-test database.
Do not copy it over an existing `.env` without reviewing the target URI.
The example URI is `mongodb://127.0.0.1:27017/hostel_management_dev?replicaSet=hmsDevRs`.

Generate a JWT secret with a cryptographic random generator, for example:

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Keep the result in a protected secret manager. Do not place actual values in
source control, support tickets, logs, or shell history. Do not rotate the
existing secret without a planned token invalidation window.

## HTTPS reverse proxy

For a conventional server deployment, use one backend instance behind a
trusted HTTPS-terminating reverse proxy. Terminate TLS at the proxy, restrict
direct network access to the backend port, and have the proxy overwrite
forwarded headers from the actual connection. For an Nginx proxy on the same
host, a representative API block is:

```nginx
location /api/ {
    proxy_pass http://127.0.0.1:5000/api/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

Set `TRUSTED_PROXY_CIDRS` to the actual proxy source address/range only (for
example `127.0.0.1/32` for a local proxy). Express proxy trust is disabled
when this variable is unset. Never use unrestricted trust such as `true` or
`0.0.0.0/0`. The edge should add HSTS only on HTTPS responses, including
`Strict-Transport-Security: max-age=31536000` after verifying that all covered
subdomains support HTTPS. The API port must not be publicly reachable around
the proxy. These requirements support accurate client IP rate limiting and
prevent clients from forging trusted forwarding metadata.

The current CLI startup calls `app.listen(port)` without an explicit host in
`backend/server.js`. Node may therefore bind the API to a wildcard interface;
loopback-only binding is not currently configurable. Until that is addressed,
verify the actual listener and enforce the firewall/reverse-proxy restriction
above so port 5000 is not reachable directly from untrusted networks.

For conventional/local deployments, authentication endpoints use the
in-memory limit of ten attempts per 15-minute window, with expired-entry
cleanup and a 10,000-address cap. That state is local to one backend process.
The Vercel deployment instead uses the shared atomic limiter described below.

Shutdown allows up to 10 seconds to drain HTTP requests and up to 5 seconds to
close MongoDB. The CLI installs a final process deadline of 16 seconds; if
either phase stalls, it logs a sanitized timeout and exits at that deadline.
Imported application code does not register process handlers or force process
termination. The HTTP and MongoDB phase timeouts may make shutdown finish
before the overall deadline.

The API emits security headers and a restrictive CSP for its own responses.
The frontend HTML needs a separate CSP configured at the static host or edge.
Follow [frontend/DEPLOYMENT.md](frontend/DEPLOYMENT.md) to validate it first
with `Content-Security-Policy-Report-Only`, then enforce the reviewed policy.
That policy allows the configured API origin, the current Google Fonts
resources, and the Dashboard's inline style attribute; it does not allow
inline scripts or `unsafe-eval`. Actual hosting behavior must be verified
after deployment.

## Demonstration database status

The guarded initialization procedures support the exact `hms_demo_v2` target
(`--target=demo_v2`) for a separate, empty demonstration database. The original
`hms_demo` has a previously diagnosed legacy Student room projection
inconsistency and remains unchanged; its recovery is deferred until the
required encrypted backup storage is available. Do not point application
traffic at `hms_demo` as a workaround. Follow
[`backend/IDENTITY_MIGRATION.md`](backend/IDENTITY_MIGRATION.md) and
[`backend/HOUSING_MIGRATION.md`](backend/HOUSING_MIGRATION.md) for the guarded
`hms_demo_v2` initialization sequence.

### New hosted academic demonstration database

`npm run initialize:academic-demo` is a separate empty-database bootstrap for
the exact database name `hms_academic_demo`. It does not add an Atlas hostname
to the existing local migration allowlists. The operator must obtain owner
approval for the Atlas hostname, set that exact value in
`HMS_ACADEMIC_DEMO_ATLAS_HOST`, repeat it in the CLI confirmation, and supply
an authenticated SRV or exact approved three-host standard URI through
`HMS_ACADEMIC_DEMO_MIGRATION_URI`. The URI and credentials are never printed;
do not place them in command arguments, logs or source control.

For the existing encrypted-backup mode, quiesce every application writer, set
`APPLICATIONS_ENABLED=false`, prepare a fresh restricted encrypted backup,
and create the documented `backup-manifest.json` for this exact database.
The manifest must contain `source.atlasHost` and `source.database`, archive
path/size/SHA-256, age passphrase encryption and successful dump/encryption/
authenticated-decryption exit codes, restricted ACL owner/principal evidence,
`restoreTested: false`, and a matching pre/post baseline comparison. Set
`HMS_ACADEMIC_DEMO_BACKUP_MANIFEST`, its exact SHA-256 in
`HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256`, and the protected directory in
`HMS_ACADEMIC_DEMO_BACKUP_ROOT`. The archive and manifest must be within that
restricted directory. The passphrase remains in the operator's local custody;
the utility does not request or store it. This evidence verifies a backup
copy, not restoration recoverability.

For a first-time initialization only, the separately guarded `empty-evidence`
mode may be used when a valid encrypted backup cannot be created for the
verified empty Atlas database. It writes an evidence file locally but performs
no database writes. The file records the exact approved Atlas target, standard
URI hosts, replica-set identity, validated TLS, writable-primary and
transaction checks, UTC timestamp, empty collection and document inventory,
and a canonical inventory SHA-256. It explicitly records `isBackup: false`
and `restoreTested: false`; it is neither a backup nor proof of restoration.
Store the evidence outside the repository in a restricted owner-controlled
directory. Preserve its printed checksum for explicit confirmation in both
the dry run and apply.

Run from the repository root in a dedicated PowerShell session. Replace the
hostname only with the independently approved Atlas hostname; populate the
URI from protected secret configuration without displaying or logging its
credential value. Both accepted forms require `authSource=admin`,
`replicaSet=atlas-12trs6-shard-0`, `retryWrites=true`, `tls=true`, and
`w=majority`, with TLS certificate and hostname verification enabled. The
approved SRV seed is `qau-hms-cluster.jymgmam.mongodb.net`. The standard URI
must contain exactly these three seeds on port 27017:
`ac-pxrlltj-shard-00-00.jymgmam.mongodb.net`,
`ac-pxrlltj-shard-00-01.jymgmam.mongodb.net`, and
`ac-pxrlltj-shard-00-02.jymgmam.mongodb.net`. Additional URI options, hosts,
ports, direct-connection mode, and invalid-certificate flags are rejected.

```powershell
$env:NODE_ENV = 'test'
$env:APPLICATIONS_ENABLED = 'false'
$env:HMS_ACADEMIC_DEMO_ATLAS_HOST = 'qau-hms-cluster.jymgmam.mongodb.net'
# Inject from the approved secret manager; do not echo or type credentials
# into a command that will be retained in shell history.
$env:HMS_ACADEMIC_DEMO_MIGRATION_URI = '<secret-manager supplied URI>'
$env:HMS_ACADEMIC_DEMO_BACKUP_ROOT = '<restricted backup directory>'
$env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST = '<restricted directory>\backup-manifest.json'
$env:HMS_ACADEMIC_DEMO_BACKUP_MANIFEST_SHA256 = '<verified manifest SHA-256>'
$confirm = @(
  '--owner-approved-atlas-host=qau-hms-cluster.jymgmam.mongodb.net',
  '--confirm-target=ACADEMIC_DEMO:hms_academic_demo:qau-hms-cluster.jymgmam.mongodb.net',
  '--confirm-empty=ACADEMIC_DEMO:hms_academic_demo:EMPTY',
  '--application-traffic-disabled-confirmed',
  '--all-writers-quiesced-confirmed',
  '--verified-backup-confirmed',
  '--empty-inventory-confirmed'
)
npm.cmd run initialize:academic-demo -- --mode=dry-run @confirm
# Apply only after independently reviewing the read-only plan and confirming
# the Atlas hostname, empty inventory, backup and quiesced writers again:
npm.cmd run initialize:academic-demo -- --mode=apply @confirm --apply-authorized-confirmed

# After full startup readiness passes, provision Admin through the existing CLI.
$env:NODE_ENV = 'production'
$env:MONGO_URI = '<same protected Atlas target>'
$env:JWT_SECRET = '<stable secret of at least 32 bytes from the secret manager>'
$env:CORS_ORIGINS = 'https://<approved-frontend-origin>'
$env:INITIAL_ADMIN_EMAIL = '<fictional administrator email>'
$env:INITIAL_ADMIN_PASSWORD = '<locally generated compliant password>'
npm.cmd run provision:admin
```

When the verified empty database cannot yield a usable encrypted archive, use
the separately approved empty-state evidence sequence instead. Create a new
restricted directory outside the repository first. The evidence file is not a
backup and does not prove restore capability.

```powershell
$env:NODE_ENV = 'test'
$env:APPLICATIONS_ENABLED = 'false'
$env:HMS_ACADEMIC_DEMO_ATLAS_HOST = 'qau-hms-cluster.jymgmam.mongodb.net'
$env:HMS_ACADEMIC_DEMO_MIGRATION_URI = '<inject from protected secret configuration>'
$env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT = '<new restricted directory outside the repository>'
$env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_PATH = Join-Path $env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT 'empty-state-evidence.json'
$common = @(
  '--owner-approved-atlas-host=qau-hms-cluster.jymgmam.mongodb.net',
  '--confirm-target=ACADEMIC_DEMO:hms_academic_demo:qau-hms-cluster.jymgmam.mongodb.net',
  '--confirm-empty=ACADEMIC_DEMO:hms_academic_demo:EMPTY',
  '--application-traffic-disabled-confirmed',
  '--all-writers-quiesced-confirmed',
  '--empty-inventory-confirmed'
)

# Stage 1: database-read-only evidence generation; output file must be new.
$evidenceOutput = Join-Path $env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT 'evidence-generation-output.txt'
npm.cmd run initialize:academic-demo -- --mode=empty-evidence @common 2>&1 |
  Tee-Object -FilePath $evidenceOutput
$evidenceExitCode = $LASTEXITCODE
if ($evidenceExitCode -ne 0) { throw 'Evidence generation failed; do not continue.' }
# Copy the printed evidence checksum into the next value; do not edit the file.
$env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256 = '<printed evidence SHA-256>'
$evidenceMode = @(
  '--empty-state-evidence-mode',
  "--confirm-empty-evidence=$env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_SHA256"
)

# Stage 2: read-only plan. Preserve and review the complete JSON plan.
$planOutput = Join-Path $env:HMS_ACADEMIC_DEMO_EMPTY_EVIDENCE_ROOT 'initializer-dry-run-plan.txt'
npm.cmd run initialize:academic-demo -- --mode=dry-run @common @evidenceMode 2>&1 |
  Tee-Object -FilePath $planOutput
$initializerDryRunExitCode = $LASTEXITCODE
if ($initializerDryRunExitCode -ne 0) { throw 'Dry run failed; do not apply.' }

# Apply separately after owner review and fresh confirmation of quiescence.
npm.cmd run initialize:academic-demo -- --mode=apply @common @evidenceMode `
  --empty-state-initialization-authorized-confirmed
$initializerApplyExitCode = $LASTEXITCODE
if ($initializerApplyExitCode -ne 0) { throw 'Apply failed; stop and inspect the target read-only.' }
```

The initializer rejects a wrong target/database, missing confirmations,
unverified backup evidence, nonempty or incompatible state, and failed
transaction/readiness checks. Dry-run performs no DDL or document writes.
Apply calls the existing guarded identity bootstrap, counter initializer and
housing migration in order, then verifies transaction, all current required
indexes, counters, canonical housing and identity readiness before returning
success. It creates the canonical H01 `Harbor Hostel`, but no Students,
accounts, academic sessions, fee structures, or other sample records. Create
fictional users and demo data only through approved application workflows
after readiness. Encrypted-backup mode is restartable only from its recognized
phase boundaries. Empty-state evidence mode is first-initialization only: it
rechecks the evidence checksum, live topology and zero-collection inventory
immediately before the first mutation. If interrupted, the now-populated
target fails the empty-inventory check; the evidence cannot authorize resume.
Keep traffic disabled and obtain a separate read-only recovery review. Existing
local target allowlists and empty-bootstrap restrictions are unchanged.

Atlas access review: the initializer and readiness path use database-scoped
`readWrite` capabilities for collection/index inspection and creation, CRUD,
and transactions. The Atlas topology check uses `hello` plus the driver
topology view; it does not request cluster-wide `replSetGetStatus`. The
identity utility contains an obsolete-index removal branch, but an empty
inventory has no application collection or obsolete index, so that branch is
not part of this initialization path. A database user scoped only to
`hms_academic_demo` with Atlas `readWrite` is sufficient for the described
operations; no project-wide or cluster-administrator database role is
required. Confirm the Atlas user is actually assigned that database role in
the target project before running the dry run.

Encrypted-backup mode still requires a positive-size archive, matching hash,
successful dump/encryption/authenticated-decryption evidence and target-matched
manifest. If an empty database cannot produce that archive, do not fabricate
backup evidence; use only the separately selected empty-state evidence mode.
That evidence is not a backup and cannot be used to resume partial state.

## MongoDB and startup readiness

Use an authenticated, TLS-protected MongoDB replica set or sharded cluster on
a private network. Standalone MongoDB is unsupported because application
workflows require transactions. Grant the application only the database
permissions it needs. At the I.2 checkpoint, startup required 35 indexes (the
prior 33 plus two AuthSession indexes) and both identifier counters; later
source may add indexes, so inspect current readiness definitions before
deployment. Prepare and verify prerequisites through a reviewed, backed-up
deployment procedure. The application has `autoIndex` disabled and
does not create, replace, or repair indexes or counters.

Startup connects to MongoDB, verifies a writable transaction-capable topology
with a read-only transaction probe, verifies all required index definitions,
and verifies the Payment and Maintenance counters are valid and not behind
existing identifiers. It starts listening only after these checks pass. A
failure disconnects from MongoDB and reports a sanitized actionable message.
Use `backend/COUNTER_INITIALIZATION.md` for one-time counter preparation; do
not reset counters after identifier allocation starts.

The Hostel/Bed/Allotment rollout requires canonical housing records and a
separate reviewed data/index transition before an existing database can pass
startup. Startup checks H01, Room/Bed inventory, active allotment references,
and compatibility projections without repairing them. Follow
[`backend/HOUSING_MIGRATION.md`](backend/HOUSING_MIGRATION.md); no migration
script is executed automatically.

For physical backups, isolated historical restores, verification evidence,
and recovery limitations, follow [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

Provision the first administrator through the controlled CLI, not public
registration. Place `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` in a
short-lived protected environment for the command, then run:

```powershell
npm run provision:admin
```

The command refuses to overwrite or promote an existing account. Remove the
temporary provisioning variables from the environment immediately afterward.
Initial Administrator passwords follow the same 15–128 Unicode code-point
policy as new Student and Staff passwords.

Login accepts existing shorter passwords and bounds submitted password input
to 1,024 Unicode code points. A legacy credential longer than that bound is a
theoretical compatibility exception and will not authenticate; handle such an
account through a separately controlled recovery process. The application does
not automatically reset or migrate existing password hashes.

## Smoke checks and operations

New logins and Student registrations issue Bearer JWTs backed by an
`AuthSession`. Tokens retain a seven-day absolute expiry and authenticated
requests are rejected after 30 minutes of inactivity. Each request checks
server-side revocation and advances activity monotonically. Concurrent
sessions are independent; logout revokes only the presented session, while
account disablement and linked Student archival revoke that account's active
sessions. Tokens issued before session-backed claims are required are rejected
and users must sign in again. Successful authentication/session changes are
audited transactionally; failed-login audit events do not retain attempted
emails or credentials. Session and audit records are not automatically
purged. Prepare AuthSession indexes with guarded procedures before startup;
automatic index creation remains disabled. See
[the final security summary](docs/final/SECURITY_AND_ROLES.md).

After deployment, verify the frontend origin, configured API origin, CORS
preflight and authenticated API behavior from the actual browser environment.
Confirm startup passed transaction, index, and counter readiness; inspect
proxy/TLS/HSTS headers; check CSP reports before enforcement; and verify logs
contain no secrets. Test SIGTERM and SIGINT with active requests in a staging
deployment to confirm the bounded drain and MongoDB disconnect behavior.
Mocked shutdown tests do not replace this operational check.

## Split Vercel Hobby deployment

The repository can be connected to two Vercel projects on the same branch:
the backend project uses the repository root, and the frontend project uses
`frontend`. The root `index.js` exports the existing Express app. On Vercel,
the app runs as one Node.js Function; it does not call `listen()`. A warm
function instance reuses its Mongoose connection and runs transaction, index,
counter, housing and identity readiness once before serving requests. Local
`npm start` continues to use `backend/server.js` and the ordinary listener.

### Backend Vercel project

- Git branch: `deployment/academic-demo`.
- Root Directory: repository root (`.`); do not restrict access to parent
  directories.
- Framework Preset: Express; Node.js runtime: 22.x.
- Install Command: `npm ci`; Build Command and Output Directory: leave at the
  Express framework defaults (no frontend build output is served here).
- The committed `vercel.json` sets the Function maximum duration to 60 seconds.
- Use the generated backend project HTTPS origin as the frontend's API host.

Set these Production environment values in the backend project. Keep secrets
out of `vercel.json`, source, CLI arguments and frontend variables:

| Variable | Required value |
| --- | --- |
| `NODE_ENV` | `production` |
| `MONGO_URI` | Secret Atlas URI for the existing `hms_academic_demo` database using TLS and the least-privilege `hms_backend` user. Do not provision or migrate the database from the app. |
| `JWT_SECRET` | Stable random secret, at least 32 bytes; changing it invalidates existing JWTs. |
| `CORS_ORIGINS` | Exact HTTPS origin of the frontend project, without path, slash, wildcard or query. Add another exact origin only for a separately controlled deployment. |
| `AUTH_RATE_LIMIT_REST_URL` | HTTPS origin of a shared Upstash Redis REST database. |
| `AUTH_RATE_LIMIT_REST_TOKEN` | Secret Upstash REST token, server-side only. |
| `APPLICATIONS_ENABLED` | `true` only when public application submission is intended; otherwise `false`. |
| `REGISTRATION_CODE_TTL_HOURS` | Optional integer 1–720; defaults to 24. |

Vercel supplies `VERCEL=1`. The backend then trusts one Vercel proxy hop,
because Vercel overwrites `X-Forwarded-For` with the public client IP. Do not
set `TRUSTED_PROXY_CIDRS` for this project or enable unrestricted proxy trust.
The shared Redis limiter atomically preserves the existing ten-attempt,
15-minute authentication IP budget across concurrent function instances. The
public application submission and tracking routes also use this store with
separate 5-per-15-minute and 20-per-15-minute limits and independent Redis
key namespaces. Keys are HMAC-hashed with the server JWT secret. A limiter
outage fails the corresponding operation closed with HTTP 503. Configure the
Redis URL/token before the first function request; process-local development
limiters are retained for local use.

### Frontend Vercel project

- Git branch: `deployment/academic-demo`.
- Root Directory: `frontend`.
- Framework Preset: Vite.
- Install Command: `npm ci`; Build Command: `npm run build`; Output Directory:
  `dist`.
- Set `VITE_API_BASE_URL` to `https://<backend-project-domain>/api` for the
  Production environment. It is a public URL, never a secret.
- `frontend/vercel.json` supplies the SPA fallback and baseline security
  headers. The Vercel build injects an enforced CSP containing the exact API
  origin derived from the HTTPS `VITE_API_BASE_URL`; missing or non-HTTPS API
  configuration fails the Vercel build. `X-Frame-Options` protects framing
  because browsers ignore `frame-ancestors` in a CSP meta element.

Deploy the backend first to obtain its origin, then configure and deploy the
frontend. Add that frontend's exact origin to backend `CORS_ORIGINS`, then
redeploy the backend. For Preview, use isolated Preview variables and a
non-production database; never give untrusted Preview deployments production
credentials. Verify SPA deep links, security headers, CSP violations, CORS
preflight and authenticated requests after deployment.

### Current hosted academic demo status and network limitation

The project owner reports the live Vercel Hobby sites are
[hostel-management-system-ahst.vercel.app](https://hostel-management-system-ahst.vercel.app)
and [qau-hms-backend-ahst.vercel.app](https://qau-hms-backend-ahst.vercel.app).
The owner also reports the existing Atlas `hms_academic_demo` database is
initialized with 35 required indexes and that the shared Upstash REST limiter
is configured for authentication and public application submission/tracking.
These live settings and database state were not independently inspected for
this documentation update.

Vercel Hobby functions use dynamic outbound IPs. The project owner reports
temporary unrestricted Atlas IP access to support connectivity. This leaves
Atlas ingress broadly exposed (effectively an all-source allowlist) even when
TLS and the least-privilege `hms_backend` database user are used. Treat this
as a temporary security limitation, not a production-ready network control.
Replace it with an approved restricted-egress path, such as a platform with
static egress or an approved private/static-egress relay, and then remove the
broad Atlas rule. Do not use a broad database role as a workaround. The exact
current Atlas access-list entry was not independently checked here.

The owner reports a verified encrypted backup and authenticated decryption
for `hms_academic_demo` at J.5.3. An isolated restore remains untested.
Follow [`BACKUP_RESTORE.md`](BACKUP_RESTORE.md) for backup and separately
authorized restoration procedures.

J.6 records owner-reported successful frontend and backend Vercel deployments
and online supervisor functionality checks. The owner reports 39/39 required
indexes, four additive service indexes, unchanged document fingerprints and
zero business-record writes during preparation. Existing environment secrets
and production settings must be retained. The temporary broad Atlas ingress
remains a security limitation.

The owner reports successful online functional, role-based, mobile, and
public-access checks. They are owner-reported acceptance, not independent
browser tests. The detailed tested scenarios, devices, and any unverified
edge cases were not provided, so they remain unverified.

Vercel Hobby Firewall rate limiting can be added as extra edge protection, but
its documented maximum window is ten minutes, so it does not replace the
server-side 15-minute shared authentication and public-application limiters.

Run tests without pointing at production. `npm test` runs mocked backend
tests. The real database suite is the explicit `npm run test:integration`
command and is restricted by its dedicated local-test URI guards; follow
`backend/INTEGRATION_TESTING.md` from an isolated PowerShell session.

For network-based dependency vulnerability checks, operators can run
`npm audit --omit=dev` at the repository root and `npm audit` in `frontend`
using the selected npm lockfiles. Those audits were not run as part of this
source-only deployment hardening task.
