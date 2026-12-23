# QAU HMS — Quaid-i-Azam University Hostel Management System

## 1. Project Overview

**QAU HMS** supports hostel administration, student accounts, canonical hostel/room/bed allotments, admissions applications, academic sessions, PKR fee liabilities and settlements, renewal and transfer requests, visitors, notices, complaints, and operational and financial reporting.

The versioned final requirements, traceability matrix, editable diagrams, role
and security model, and verification evidence are collected in
[docs/final](docs/final/README.md). Original SRS and design artifacts remain
historical references; see the source limitations documented there.

The project focuses on improving the accuracy of record management, reducing manual paperwork, and providing a structured approach to hostel operations.

## 2. Objectives

* Manage student and hostel records efficiently.
* Organize room allocation and room availability.
* Maintain student check-in and check-out records.
* Simplify hostel administration and daily operations.
* Improve data organization and information accessibility.
* Apply software engineering principles throughout the development process.

## 3. System Modules

The system is organized around the following functional areas:

* **Student Management:** Maintain student information and accommodation records.
* **Room Management:** Manage room details, capacity, and availability.
* **Room Allocation:** Assign rooms to students.
* **Student Check-In:** Record student arrival and hostel admission details.
* **Student Check-Out:** Record student departure and update room availability.
* **Hostel Administration:** Support the management of hostel operations and records.
* **Applications and Academic Sessions:** Manage session lifecycle and session-bound applicant review.
* **Fees and Reports:** Assess PKR liabilities, record idempotent settlements, reverse erroneous settlements, and view authorized financial and operational summaries.
* **Renewals and Transfers:** Process student requests against canonical active allotments with transactional decisions.
* **Visitors, Notices, and Complaints:** Preserve workflow history and enforce audience, ownership, and confidential-note boundaries.

### Role access summary

* **Admin:** Institutional administration, academic sessions, fee configuration/assessment/reversal, detailed reports, and notice/complaint management.
* **Warden:** Housing operations, renewal/transfer decisions, and notice/complaint management.
* **Office Staff:** Authorized operational workflows, read-only renewal/transfer/notice access, and fee liability/receipt reading and settlement.
* **Security Staff:** Restricted visitor queue, registration, check-in/out, and denial workflows.
* **Student:** Own applications, housing history, renewals, transfers, fees/receipts, visits, notices, and complaints.
* **University Management:** Aggregate institutional reports only.

Backend authorization remains authoritative. Module details are in [INTEGRATION_TESTING.md](backend/INTEGRATION_TESTING.md), [FEE_MANAGEMENT.md](backend/FEE_MANAGEMENT.md), and [REPORTING.md](backend/REPORTING.md).

## 4. Project Documentation

The project repository is organized into separate areas for development, design, and documentation.

* **SRS Documentation:** Software requirements, system scope, functional requirements, and non-functional requirements.
* **UML Diagrams:** Visual representations of the system's structure and behavior.
* **Design Documentation:** System architecture, classes, interactions, and workflows.
* **Testing Reports:** Test cases, test results, and verification documents.
* **Database Documentation:** Database structure and relationships, where applicable.
* **Frontend and Backend:** Application components organized according to the project's development structure.

For physical MongoDB backup handling, isolated recovery, verification, and
recovery limitations, see [BACKUP_RESTORE.md](BACKUP_RESTORE.md).

## 5. UML Diagrams

The UML documentation represents the system's design and behavior. Depending on the approved requirements, it may include:

* Use Case Diagram
* Class Diagram
* Sequence Diagrams
* Activity Diagrams

These diagrams help describe system functionality, relationships between classes, interactions between actors and system components, and the flow of major processes.

## 6. Repository Structure

The repository may contain the following directories and files:

text
hostel_management_system/
│
├── docs/
│   ├── 01-project-overview/
│   │   ├── project-summary.md
│   │   ├── purpose-scope-objectives.md
│   │   ├── assumptions-constraints.md
│   │   ├── project-deliverables.md
│   │   └── schedule-summary.md │
│   ├── 02-references/
│   │   └── references.md
│   │
│   ├── 03-definitions/
│   │   └── definitions.md
│   │
│   ├── 04-project-context/
│   │   ├── process-model.md
│   │   ├── methods-tools-techniques.md
│   │   └── product-acceptance-plan.md
│   │
│   ├── 05-project-planning/
│   │   ├── project-work-plan.md
│   │   ├── work-activities.md
│   │   ├── schedule-allocation.md
│   │   └── resource-allocation.md
│   │
│   └── 06-supporting-process-plans/
│       ├── risk-management.md
│       ├── quality-management.md
│       ├── configuration-management.md
│       └── maintenance-plan.md
│├── src/
│   ├── main/
│   │   ├── app.py
│   │   ├── config.py
│   │   └── routes/
│   │
│   ├── models/
│   │   ├── student.py
│   │   ├── room.py
│   │   ├── hostel.py
│   │   ├── payment.py
│   │   └── complaint.py
│   │
│   ├── services/
│   │   ├── student_service.py
│   │   ├── room_service.py
│   │   ├── payment_service.py
│   │   └── complaint_service.py
│   │
│   └── utils/
│       └── helpers.py
├── database/ 
    ├── schema.sql
│   ├── seed.sql
│   └── README.md

├── frontend/
│   ├── pages/
│   ├── components/
│   ├── css/
│   ├── js/
│   └── assets/
│
├── backend/
├── uml_diagrams/
│   ├── use_case_diagram.png
│   ├── class_diagram.png
│   ├── sequence_diagrams/
│   └── activity_diagrams/
├── tests/
│   ├── unit/
│   ├── integration/
│   └── test_database.py
├── screenshots/
│   ├── login.png
│   ├── dashboard.png
│   ├── students.png
│   ├── rooms.png
│   ├── payments.png
│   └── complaints.png
│
└── reports/
    ├── project-report.pdf
    ├── srs.pdf
    └── presentation.pptx
└── README.md

*The directory structure above is illustrative. Keep the entries aligned with the actual folders and files in the repository.*

## 7. Software Development Approach

The project follows a structured software engineering workflow:

1. Requirements gathering and analysis.
2. Preparation of the Software Requirements Specification (SRS).
3. System analysis and UML modeling.
4. Database and application design.
5. Implementation of system modules.
6. Testing and verification.
7. Documentation and maintenance.

## 8. Team Collaboration

Git and GitHub are used for version control and team collaboration. Separate branches can be used to organize work on documentation, design, database development, implementation, and testing.

Completed and reviewed changes can be merged into the `main` branch to maintain a centralized version of the project.

## 9. Current Project Status

**Project:** Hostel Management System
**Project Type:** Software Engineering / Academic Project
**Status:** Approved implementation milestones complete; production readiness
and listed verification gaps remain open.

The repository contains the implementation, operational guides, historical
project references and [final requirements/design package](docs/final/README.md).

## Complaint Management

Students can submit and follow their own complaints when linked to a non-archived
Student record; an active housing allotment is not required. Admin and Warden
manage assignment, investigation, information requests, internal notes,
resolution, rejection, reopening, and closure. Office Staff and other roles do
not have complaint access. Student-visible communication and resolution history
are separate from management-only internal notes. Complaints preserve their
history and are not hard-deleted. Routine repair requests remain in the separate
Maintenance workflow. See [INTEGRATION_TESTING.md](backend/INTEGRATION_TESTING.md)
for lifecycle safeguards, indexes, verification evidence, and the guarded demo
index procedure.

New complaints receive a server-generated resolution deadline 48 hours after
submission. Set `COMPLAINT_DEADLINE_HOURS` to an integer from 1 to 8760 to
change the duration for new submissions. Existing complaints without a deadline
remain unchanged. Admin and Warden can extend an unresolved complaint's
deadline with a required reason. Extensions retain their history and are logged
transactionally. Awaiting Student does not pause the timer. The browser updates
the displayed countdown locally and stops it on resolution or a terminal state.
Urgency is green above 24 hours, amber up to 24 hours, and red up to 6 hours or
when overdue. No database backfill or new index is required.

Notices publish immediately when an authorized Admin or Warden publishes a
draft. An optional expiry can be entered as a date and time in Pakistan time
(Asia/Karachi). The API stores the UTC instant and requires expiry after
publication. Readers stop seeing expired notices at the expiry instant, while
management retains them in history. Notices without expiry remain visible under
their existing audience rules. Countdown displays update in the browser without
polling the API. No scheduled publishing or database migration is required.

## 10. Scope boundaries and remaining work

The approved project modules are implemented; production deployment and
operational acceptance are separate. Explicit initial-scope exclusions include
an online payment gateway, native mobile app, biometrics, smart cards, QR
visitor passes, mess billing and inventory management. Performance/availability
targets, mobile/tablet acceptance, encrypted-backup restoration, and production
controls remain unverified. See the [final SRS and limitations](docs/final/SRS.md)
and [evidence record](docs/final/UAT_AND_EVIDENCE.md).

## 11. License

This project is developed for academic and educational purposes. Licensing and reuse terms can be specified by the project team if required.

=======
# Hostel Management System - Testing Documentation

This branch contains testing documentation for the Hostel Management System (HMS), Quaid-i-Azam University.

## Reports

- `reports/performance-testing-report.docx` - Performance testing plan and cases
- `reports/security-testing-report.docx` - Security testing plan and cases
- `reports/system-testing-report.docx` - System testing plan and cases
- `reports/unit-testing-report.docx` - Unit testing plan and cases
- `reports/user-acceptance-testing-report.docx` - UAT scenarios and sign-off
- `reports/test-summary-report.docx` - Summary of test coverage and status

## Test Status

The reports document proposed test cases and procedures. Test execution results, measurements, defects, and acceptance sign-off are pending. No pass/fail or security certification is claimed.

## Updating the Reports

Before execution, confirm the test cases and expected outcomes against the approved requirements and implementation. Record the build, environment, tools, test data, tester, execution date, results, and evidence. Log defects with severity, owner, and retest status. Update the test summary after execution and record the authorized UAT decision.

## Student Account Registration

An administrator can generate a one-time registration code for an existing, unlinked student with `POST /api/auth/registration-codes/:studentId` using an admin Bearer token. The plaintext code is returned only in that response; store/share it securely. Repeated code generation creates another valid code and does not revoke earlier unexpired codes. Once one is redeemed, the student is linked and outstanding codes for that student can no longer create another account.

Student signup uses `POST /api/auth/register` with JSON fields `registrationCode`, `email`, and `password`. The email must match the existing Student record. The backend supplies the account name, `student` role, and Student link; clients cannot choose `studentId` or a privileged role.

Registration codes expire after 24 hours by default. Set `REGISTRATION_CODE_TTL_HOURS` to an integer from 1 through 720 to configure the period. Codes are generated from cryptographic randomness, stored as SHA-256 hashes, and atomically marked consumed when redeemed.

### MongoDB index and transaction prerequisites

Before starting the API, provision and verify these indexes separately from application startup:

```javascript
db.users.createIndex({ email: 1 }, { unique: true })
db.users.createIndex({ studentId: 1 }, { unique: true, sparse: true })
db.registrationcodes.createIndex({ codeHash: 1 }, { unique: true })
```

The server disables Mongoose automatic index creation and checks that compatible indexes exist before it listens. It fails startup with the missing/incompatible index names and does not create, replace, or drop indexes. Before creating unique indexes, inspect for duplicate emails, duplicate non-missing `studentId` values (including explicit null values), and duplicate `codeHash` values. Resolve duplicates through an approved data-remediation procedure and inspect existing index definitions before changing them; do not delete or merge account records automatically.

For example, use read-only aggregation checks before index deployment:

```javascript
db.users.aggregate([
  { $group: { _id: { $toLower: "$email" }, count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
])
db.users.aggregate([
  { $match: { studentId: { $exists: true } } },
  { $group: { _id: "$studentId", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
])
db.registrationcodes.aggregate([
  { $group: { _id: "$codeHash", count: { $sum: 1 }, ids: { $push: "$_id" } } },
  { $match: { count: { $gt: 1 } } }
])
```

Student registration uses a MongoDB transaction for code consumption and User creation. The database must be a replica set or sharded deployment with transaction support. Standalone MongoDB deployments are not supported for this flow; the API returns a safe service-unavailable response instead of attempting non-transactional registration.

The repository's automated registration/index tests use mocked collections and sessions and never connect to MongoDB. They verify controller decisions and rollback/error handling, but do not prove MongoDB transaction isolation or actual index enforcement. Run integration tests against a dedicated, disposable replica-set test database before production deployment; never point these tests at the project or production database.

### Database model indexes and seed data

Mongoose automatic index creation is disabled (`autoIndex: false`). At the I.2 checkpoint startup required **35 indexes**, adding the two AuthSession indexes to the previous 33 (20 unique and 13 non-unique). Use current index-readiness definitions as authoritative if later changes add indexes. Startup does not create or repair indexes. Current model query indexes include:

- `students`: unique `registrationNumber` and `email` (existing model constraints).
- `rooms`: unique `number` (existing model constraint).
- `hostels`: `{ status: 1, name: 1 }`; `rooms`: `{ hostelId: 1, status: 1, archivedAt: 1 }`.
- `beds`: `{ roomId: 1, operationalState: 1, archivedAt: 1 }`; `allotments`: `{ studentId: 1, status: 1, assignedAt: -1 }` and `{ roomId: 1, status: 1 }`.
- `checkinrecords`: `{ studentId: 1, createdAt: -1 }` and `{ createdAt: -1 }` for student history and recent-record queries.
- `payments`: `{ studentId: 1, createdAt: -1 }` and `{ createdAt: -1 }` for linked payment history and recent-record queries.
- `maintenancetickets`: `{ studentId: 1, createdAt: -1 }` and `{ createdAt: -1 }` for linked requests and recent-record queries.
- `activities`: `{ createdAt: -1 }` for recent activity queries.

Before applying the new compound or partial unique indexes to an existing database, inspect duplicates and incompatible housing records, then use an approved, backed-up migration. Preserve the original global unique `Room.number` index. Never drop or replace production indexes just to make deployment pass. See [backend/HOUSING_MIGRATION.md](backend/HOUSING_MIGRATION.md) for canonical housing migration prerequisites. Non-unique history indexes can be added separately after checking the production query plan and operational impact.

Sample records are inserted only by the explicit `npm run seed:dev` command with `NODE_ENV=development`. The seed routine checks all eight housing and sample collections inside one transaction. It creates sample data only when all eight are empty, makes no changes when all eight are already populated, and rejects mixed or partially populated state before writes. Seeded Hostel, Room, Bed, Student, and Allotment records are consistent; writes and identifier allocations are transactional. Existing records are preserved, User accounts are not created or promoted, and identifier counters are never reset. The command is not run during normal server startup.

## Setup and verification

Copy the sanitized root `.env.example` to `.env`, configure the private transaction-capable development replica set named `hmsDevRs`, and provide a local JWT secret. Do not use the isolated integration URI for development. Install the committed dependencies and start Vite with:

```powershell
npm ci
Push-Location frontend
npm ci
npm run dev
Pop-Location
```

Run the backend in a separate terminal with `npm start` or `npm run dev`. The frontend uses port 8443 by default; set `CORS_ORIGINS` to the exact frontend origin. See [DEPLOYMENT.md](DEPLOYMENT.md) for HTTPS proxy, CSP, MongoDB, environment, and startup requirements, and [BACKUP_RESTORE.md](BACKUP_RESTORE.md) for backup/recovery procedures.

Run offline backend tests with `npm test`; the serial, database-backed suite is `npm run test:integration` and is restricted to `hms_test_integration`. See [INTEGRATION_TESTING.md](backend/INTEGRATION_TESTING.md) before running it. Frontend verification commands are:

```powershell
node --test frontend/tests/*.test.mjs
Push-Location frontend
.\node_modules\.bin\tsc.cmd --noEmit
npm run build
Pop-Location
```

Financial amounts use PKR and integer paisa in managed liabilities/settlements. Settlement requests require an idempotency key; bank references are normalized and duplicate-protected. Reversals are accounting corrections, not refunds. Legacy Payment records remain separate from managed financial totals. Fee roles, API behavior, and accounting rules are detailed in [FEE_MANAGEMENT.md](backend/FEE_MANAGEMENT.md).

New Student, Staff, and initial Administrator passwords must be primitive strings containing 15–128 Unicode code points. Login continues to accept existing shorter passwords and limits input to 1,024 code points. An unusually long legacy password exceeding that login bound will not authenticate; such credentials require a separately controlled recovery process. Password hashes retain the existing `salt:hash` encoding; password hashing and verification use asynchronous scrypt. The application does not reset or migrate existing passwords.

Before the backend listens, startup verifies a writable transaction-capable replica set or sharded topology, required indexes (35 at the I.2 checkpoint), valid non-lagging Payment and Maintenance identifier counters, canonical H01/Room/Bed/Allotment consistency, identity readiness, and AuthSession index readiness. It does not create or repair indexes, counters, sessions, or housing data. Existing databases require the reviewed data/index transition described in [HOUSING_MIGRATION.md](backend/HOUSING_MIGRATION.md) before startup; no migration is run automatically. See [DEPLOYMENT.md](DEPLOYMENT.md) and the counter guide for other deployment prerequisites.

## Deployment and remaining validation

The owner reports the academic demo is live on Vercel Hobby:
[QAU HMS frontend](https://hostel-management-system-ahst.vercel.app) and
[backend API](https://qau-hms-backend-ahst.vercel.app). The owner reports
`hms_academic_demo` is initialized with 39 required indexes, Upstash shared
rate limiting is configured for authentication and public applications, and
functional, role-based, mobile, and public-access checks succeeded. These
deployment and acceptance results were not independently verified for this
documentation update.

The owner reports temporary unrestricted Atlas IP access is in use because
Vercel Hobby functions have dynamic egress. This broad network exposure is a
security limitation, not a production-ready network control; replace it with
an approved restricted-egress path. The owner reported a verified encrypted
hosted backup; restoration remains untested. Individual acceptance edge cases and quantified
reporting performance remain unverified. The current Vite build also emits
native config-loader and large-chunk warnings. See [deployment guidance](DEPLOYMENT.md)
and the [acceptance evidence](docs/final/UAT_AND_EVIDENCE.md).

J.6 records owner-confirmed online acceptance of complaint deadlines and
extensions, notice expiration countdowns, Hostel Services catalogue and request
workflows, and Provost positions with unchanged role permissions. The owner
reports successful frontend and backend Vercel deployments. See the
[supervisor deployment record](docs/SUPERVISOR_DEPLOYMENT.md).

## H.8 final verification status

* Backend offline: **433/433**, native exit code **0**.
* Serial integration: **120/120**, native exit code **0**; exact-ID fixtures cleaned, **33/33** required indexes verified at the H.8 checkpoint before I.2 added AuthSession indexes, migration metadata preserved, counters valid at payment **605** and maintenance **387**.
* Frontend tests: **108/108**, TypeScript check exit code **0**, production build exit code **0**.
* The owner reported browser acceptance from earlier milestones and reported the settlement CORS correction browser-tested. No new browser or Compass acceptance was performed during H.8. The earlier Compass observation of zero managed settlements is historical only.

The integration database rests without H01 after test cleanup by design: each HTTP test harness creates and removes its own H01 fixture. This is not a production startup configuration; normal startup requires prepared canonical housing inventory.

## I.4 final acceptance evidence

The project owner supplied final regression results of **448/448 backend
offline**, **129/129 MongoDB integration**, and **114/114 frontend tests**;
TypeScript verification and the production build passed. The reported combined
full-regression result was **691/691**. These are owner-provided results, not
commands run for this documentation update, and the combined regression was
not rerun after the subsequent completed-state migration utility corrections;
those corrections passed **18/18 focused migration tests**.

The owner also confirmed browser and MongoDB Compass acceptance of login and
hashed AuthSession creation, seven-day absolute-expiry behavior and activity
updates, server-side logout/revocation, login/logout and privacy-safe failed
login audit events, independent concurrent sessions, desktop resizing and
collapsible navigation, and restart persistence with business records and JWT
secret preserved. This is owner-reported acceptance, not an independent
browser run.

The authorized `hms_demo_v2` preparation now has **35/35 required indexes**,
**24 collections**, **138 documents**, and **71 physical indexes**; existing
business records were preserved. The encrypted backup archive, manifest,
checksum, and authenticated decryption were verified. Restore testing remains
deferred. Mobile-device acceptance, deferred H.7 manual checks, Mermaid
rendering, room-number uniqueness policy, performance/availability evidence,
and production readiness remain open limitations. See
[`docs/final/UAT_AND_EVIDENCE.md`](docs/final/UAT_AND_EVIDENCE.md) for the
evidence distinctions and remaining acceptance gaps.
