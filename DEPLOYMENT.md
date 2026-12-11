# QAU HMS deployment guide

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

Deploy one backend instance behind a trusted HTTPS-terminating reverse proxy.
Terminate TLS at the proxy, restrict direct network access to the backend
port, and have the proxy overwrite forwarded headers from the actual
connection. For an Nginx proxy on the same host, a representative API block is:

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

Authentication endpoints retain the in-memory limit of ten attempts per
15-minute window, with expired-entry cleanup and a 10,000-address cap. This
state is local to one backend process: a restart clears it, and it is not
shared across multiple instances. Deploy one backend instance as described
here; horizontal scaling requires a separately approved shared limiter design.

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

Run tests without pointing at production. `npm test` runs mocked backend
tests. The real database suite is the explicit `npm run test:integration`
command and is restricted by its dedicated local-test URI guards; follow
`backend/INTEGRATION_TESTING.md` from an isolated PowerShell session.

For network-based dependency vulnerability checks, operators can run
`npm audit --omit=dev` at the repository root and `npm audit` in `frontend`
using the selected npm lockfiles. Those audits were not run as part of this
source-only deployment hardening task.
