# Security, roles, and data boundaries

## Authentication and sessions

- Bearer JWT remains the client credential; issuance is backed by an
  `AuthSession` record containing only a hash of a random capability.
- Absolute token/session lifetime is seven days. A request is accepted only
  when the session is unrevoked and has activity within the prior 30 minutes.
- Each successful authenticated request advances activity monotonically;
  activity does not renew absolute expiry or revive expired/revoked sessions.
- Multiple independent sessions are allowed. Logout revokes the presented
  session; disabling an account and archiving a linked Student revoke active
  sessions transactionally. Legacy JWTs without session claims are rejected.
- Already-authorized in-flight operations may finish; subsequent requests are
  denied. There is no polling heartbeat or automatic session/audit deletion.
- Successful login/session issuance/logout auditing is transactional. Failed
  login audit records are generic and exclude attempted email, credentials,
  tokens, and raw session identifiers. Mandatory audit/storage failures fail
  closed.
- Startup requires unique `{ sessionIdHash: 1 }` and nonunique
  `{ userId: 1, revokedAt: 1, lastActivityAt: -1 }`; indexes are prepared by
  guarded procedures, never automatic startup repair.

### Owner-confirmed authentication acceptance

For final I.4.4 acceptance, the owner confirmed browser/Compass checks of login
and hashed session creation, seven-day absolute-expiry behavior, activity
timestamp updates, current-session logout with persisted revocation,
successful login/logout audit events, and privacy-safe failed-login auditing.
The owner also confirmed two independent unrevoked sessions before logging
out from Incognito and one afterward, plus persistence through application
restart with the JWT secret unchanged. These are owner-reported manual checks;
they are not independent security testing or evidence of a seven-day wait.
The 448/448 backend, 129/129 integration, 114/114 frontend, and 691/691
combined regression counts were supplied as prior results. The combined
regression was not rerun after later migration utility corrections; the
focused migration tests passed 18/18. No new security or regression tests
were run for this documentation update.

## Role summary

Server route authorization is authoritative; hidden frontend controls are not
an access-control boundary.

| Role | Main authorized capabilities |
| --- | --- |
| Admin | Student/account administration; academic-session management; fee structure and assessment, settlements/reversals; detailed reports; notice and complaint management; housing and application administration. |
| Warden | Housing and application operations; renewal/transfer decisions; visitor operations; notice/complaint management. |
| Office Staff (`office_staff`) | Authorized operational workflows; view renewals/transfers/notices; fee liability access and settlement; limited read-only visitor records. |
| Security Staff | Limited visitor registration, queue, check-in/out and denial; no general Student or complaint access. |
| Student | Own profile, applications, allotment, renewal/transfer requests, fees/receipts, visits, matching notices, and own complaints. |
| University Management | Aggregate reports only; no Student-level complaint or operational visitor access. |
| General/legacy Staff | Transitional operational permissions only where explicit routes permit; no expansion from this summary. |

Details and exceptions are enforced in backend route/controller policy. The
original role labels in historical diagrams (e.g. “Hostel Office Staff”,
“System Administrator”, “Management”) are not identical to the implemented
role identifiers; see the table as a functional mapping, not exact historical
terminology.

## Privacy and integrity controls

Canonical ownership uses MongoDB ObjectId relationships and identity claims.
Student endpoints scope reads and writes to the authenticated linked Student.
Complaint internal notes are excluded from Student projections and Activity
content. Visitor and report projections minimize personal information. Fee
receipts are owner-scoped; bank reference and credential fields are not general
report output. Activities avoid secrets and sensitive body content.

MongoDB automatic indexes are disabled. Startup requires a transaction-capable
replica set/sharded topology, compatible required indexes, valid identifier
counters, housing consistency, identity readiness, and session index
readiness. Do not bypass those checks. At the I.2 checkpoint the required
index count was 35; later feature work can change that count, so use the
current deployment/integration runbook rather than assuming a frozen number.

## Security limits and deployment responsibilities

The project has no independent penetration-test or security-certification
evidence. Production still requires HTTPS termination, explicit CORS origins,
protected secrets, restricted network/firewall access, reviewed CSP/HSTS at
the frontend edge, least-privilege MongoDB credentials, encrypted backups,
retention/key custody, monitoring, and tested recovery. The current backend
CLI may bind to a wildcard interface; follow the firewall/proxy restriction
in [DEPLOYMENT.md](../../DEPLOYMENT.md). Rate-limit state is process-local and
requires a separate design before horizontal scaling.
