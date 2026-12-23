# UAT and verification evidence

For J.5.1, the owner confirmed local browser acceptance of the supervisor
enhancements. J.6 records owner-confirmed successful online functionality
checks for complaint deadlines and extensions, notice expiration countdowns,
Hostel Services catalogue and request lifecycle, and Provost positions with
existing permissions. The owner reports successful frontend and backend Vercel
deployments. These results were not independently observed here.

The owner reports Atlas preparation created four approved indexes, verified
39/39 required indexes with none missing, preserved the document fingerprint
and performed zero business-record writes. Dry-run, apply and post-check
exited 0. Encrypted backup and authenticated decryption were reported passed;
restore testing remains unverified.

J.4.1/J.4.2 automated verification and J.4.3 local readiness are separate
from hosted browser acceptance. Restricted Atlas ingress remains outstanding. See
[supervisor deployment preparation](../SUPERVISOR_DEPLOYMENT.md).

This record distinguishes automated evidence, historical reports, and
owner-reported acceptance. No browser, database, or test suite was run for
documentation Task I.3.

## Historical automated verification

The project owner supplied the following H.8 completion results:

| Suite | Reported result | Scope note |
| --- | ---: | --- |
| Backend offline | 433/433 | Historical H.8 run. |
| MongoDB integration | 120/120 | Historical run against the isolated integration database; 33/33 indexes were reported at that checkpoint. |
| Frontend | 108/108 | Historical H.8 run. |
| TypeScript and production build | Passed | Historical H.8 report. |

I.2 targeted evidence supplied in the project checkpoint:

| Area | Reported result |
| --- | --- |
| Session backend offline tests | 11/11 targeted session tests; prior implementation report also recorded 75 focused plus 14 additional targeted tests. |
| Session real integration | 9/9 against the isolated integration environment. |
| Session frontend logout tests | 14/14; TypeScript and production build passed. |
| Required indexes | 35/35 at the I.2 final checkpoint. |

Counts refer to different points/scopes and must not be summed. The H.8 index
count predates the two AuthSession indexes; the I.2 result reports 35. These
results are historical evidence, not a fresh run or a current live database
claim.

## Acceptance evidence

Earlier milestone reports include owner-confirmed browser acceptance for
housing, renewals, transfers, visitors, notices, and complaints. This document
records those as **owner-reported**, not independently observed in this final
documentation task. The original desktop-oriented browser checks do not
establish mobile or tablet acceptance. An earlier localhost versus
`127.0.0.1` frontend connectivity issue was recorded, but its underlying cause
was not independently verified.

## Outstanding verification

- Encrypted logical archive SHA-256 and authenticated decryption were reported
  successful for a demo backup; an isolated restore of that encrypted archive
  has not been completed.
- The `hms_demo_v2` database's guarded AuthSession index preparation is
  complete: 35/35 required indexes are ready, with 24 collections, 138
  documents, 71 physical indexes, and zero AuthSession documents. This is the
  fictional local demo database only; it does not establish production
  readiness.
- No quantified performance/load, availability, disaster-recovery RTO/RPO,
  mobile/tablet, or production-hosting acceptance is available.
- The historical standalone physical recovery rehearsal tested opening a
  physical copy for read-only inspection; it did not prove replica-set,
  transaction, or application recovery.
- Final release UAT should record tester, build/commit, browser/device, date,
  scenario outcome, defects, and sign-off rather than infer them from automated
  tests.

## Recommended final academic evidence capture

1. Attach the exact commit and test reports for the submitted build.
2. Capture fresh Admin, Warden, Office Staff, Security Staff, University
   Management, and Student acceptance scenarios as applicable.
3. Record mobile/tablet acceptance separately if required by the course.
4. State explicitly that production deployment and encrypted restore remain
   unverified unless separately completed and evidenced.

## I.4.1A final regression resolution

The final backend offline run passed **448/448** (native exit code **0**).
The complete serial integration suite passed **129/129** (native exit code
**0**, stderr empty). The previously completed frontend suite passed
**114/114**, TypeScript checking passed, and the production build passed; those
frontend checks were not repeated because this task changed no frontend files.
The build reported the existing Vite native config-loader and large-chunk
warnings.

The first post-session integration run's legacy-token failures were corrected
by issuing fixture-owned session-backed tokens; explicit legacy-token tests
remain unchanged. The later four reported failures represented three causes:
(1) the registration Activity rollback test expected HTTP 500, while the
authentication service correctly returns generic HTTP 503 when required audit
storage fails; its rollback assertions now run and pass; (2) the Activity
history subtest dereferenced `registeredUser` before the failed earlier
assertion allowed the successful registration retry, so it was a cascade, not
a separate defect; and (3) the seed integration precondition rejected
retained generic authentication-failure audit events. The seed guard now
allows only `auth.login.failure` records with `actorType=system` and
`resourceType=authentication`, while still rejecting unrelated or malformed
Activity. The test verifies exact preservation of those baseline audit rows.
The affected integration files passed **22/22**, and the seed offline tests
passed **13/13** before the final full runs.

Read-only checks before and after execution used only
`mongodb://127.0.0.1:27018/hms_test_integration?replicaSet=hmsTestRs`. They
confirmed a writable `hmsTestRs` primary, **35/35 required indexes**,
transaction and identity readiness, and completed identity migration
metadata. After the final run all test-owned business collections were empty.
Payment and maintenance counters remained valid and were not reset (final
sequences **700** and **437**). The 16 retained Activity records consisted of
the migration completion event and 15 generic system/authentication
failed-login audit events; no fixture-owned Activity remained. H01 remains
intentionally absent at rest and is created and removed by the HTTP fixture
lifecycle. No independent browser or mobile/tablet acceptance was performed
for I.4.1A.

## I.4.4 final acceptance evidence

The project owner supplied the following final regression and build results.
They are recorded evidence, not tests rerun for this documentation task:

| Check | Owner-reported result | Evidence boundary |
| --- | --- | --- |
| Backend offline | 448/448 | Reported final suite result. |
| MongoDB integration | 129/129 | Reported against the authorized isolated integration environment. |
| Frontend | 114/114 | Reported complete frontend suite. |
| Combined full regression | 691/691 | Owner-reported combined result; it was not rerun after the later completed-state migration utility corrections. |
| TypeScript and production build | Passed | Owner-reported; not rerun for documentation changes. |
| Completed-state migration utility | 18/18 focused tests | Run after the migration utility corrections; these do not replace the full regression rerun. |

The owner confirmed browser and Compass acceptance of:

- Backend/frontend startup, login, and hashed `AuthSession` creation.
- Seven-day absolute-expiry behavior and session activity timestamp updates.
- Server-side logout with persisted revocation, successful login/logout audit
  events, and failed-login audit events without credentials in the audit data.
- Independent concurrent sessions: two unrevoked sessions before Incognito
  logout and one afterward.
- Desktop viewport resizing, collapsible navigation, and restart persistence
  with the JWT secret unchanged and business records preserved.

These are owner-confirmed manual results; no independent browser or Compass
session was performed for this evidence update. The seven-day item records the
owner's acceptance check and does not claim a seven-day wait was observed here.

The owner reported successful preparation of the authorized fictional
`hms_demo_v2`: **35/35 required indexes**, **24 collections**, **138 documents**,
**71 physical indexes**, zero `AuthSession` documents, and preservation of
existing business records, counters, and completed identity metadata. The
encrypted backup archive and manifest checksums and authenticated decryption
were verified. Decryption is not restoration; no isolated restore test is
claimed.

Remaining limitations at the I.4.4 checkpoint were deferred H.7 manual checks,
isolated encrypted-backup restoration, Mermaid rendering, resolution of the
Room-number uniqueness policy, measured performance and availability, and
production deployment/security readiness. The owner later reported mobile
acceptance for the live demo below; device and scenario details were not
supplied and were not independently verified.

## Vercel academic demo deployment

The project owner reports the following live sites, both hosted on Vercel
Hobby:

- Frontend: [hostel-management-system-ahst.vercel.app](https://hostel-management-system-ahst.vercel.app)
- Backend: [qau-hms-backend-ahst.vercel.app](https://qau-hms-backend-ahst.vercel.app)

The owner reports Atlas database `hms_academic_demo` is initialized with 35
required indexes and that Upstash shared rate limiting is active for
authentication and public application submission/tracking. The owner also
reports successful online functional, role-based, mobile, and public-access
testing. These deployment and acceptance results are not independently
verified here. Specific test scenarios, device/browser matrix, and individual
edge-case outcomes were not supplied; those remain unverified.

The owner reports temporary unrestricted Atlas IP access is used for Vercel
Hobby connectivity. This is a security limitation: broad source-IP access is
not equivalent to a restricted production network boundary. A populated
`hms_academic_demo` backup and authenticated decryption were reported verified
at J.5; successful restoration remains unverified.
The earlier encrypted `hms_demo_v2` archive/decryption evidence is for a
different database and does not prove hosted database recoverability.

The 448/448 backend, 129/129 integration, 114/114 frontend, and 691/691
combined results above are historical owner-provided regression evidence,
not fresh deployment tests. The migration utility passed 18/18 focused tests
after those regression results. Subsequent Vercel-specific and application
rate-limit focused checks passed 22/22, with syntax checks and `git diff --check`
passing; these targeted results do not replace a full post-deployment
regression. TypeScript and local/Vercel-mode frontend builds passed during the
earlier Vercel implementation work; deployment behavior was not independently
tested.

Outstanding deployment actions include replacing the broad Atlas ingress
with an approved restricted-egress path, creating and verifying a backup and
restore procedure for the populated cloud database, and recording detailed
acceptance evidence for scenarios and devices not covered by the owner's
summary.
