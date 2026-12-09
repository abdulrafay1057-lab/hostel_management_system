# Hostel Management System

## 1. Project Overview

The **Hostel Management System (HMS)** is a software engineering project designed to manage and organize hostel-related activities efficiently. The system aims to simplify hostel administration, student accommodation, room allocation, student check-in and check-out, and the management of hostel records.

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

*Note: The final modules will depend on the approved Software Requirements Specification (SRS).*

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
**Status:** Under Development

The repository serves as the central location for project documentation, diagrams, source code, and testing materials as they become available.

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

## 10. Future Enhancements

Potential future improvements include:

* Automated room allocation.
* Online hostel admission requests.
* Fee and payment management.
* Reports for hostel occupancy and student records.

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

Mongoose automatic index creation is disabled (`autoIndex: false`). Startup verifies thirteen required unique indexes: User email and sparse Student link; RegistrationCode hash; Student email and registration number; Hostel code; the retained global Room number and compound Hostel/Room number; Room/Bed label; the two exact active-Allotment uniqueness constraints; Payment transaction ID; and Maintenance ticket ID. Startup does not create or repair these indexes. Other schema-declared query-supporting indexes may require a separately reviewed deployment migration. Current model query indexes include:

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

## Current application operation

Install the backend and frontend dependencies from their respective directories with the committed npm lockfiles:

```powershell
npm ci
Push-Location frontend
npm ci
Pop-Location
```

Run the backend with `npm start` or `npm run dev`; run the frontend with `Push-Location frontend; npm run dev; Pop-Location`. Build the production frontend from `frontend` with `npm run build`. See [DEPLOYMENT.md](DEPLOYMENT.md) for production proxy, CSP, MongoDB, environment, and startup readiness requirements, and [BACKUP_RESTORE.md](BACKUP_RESTORE.md) for database backup and recovery procedures.

New Student, Staff, and initial Administrator passwords must be primitive strings containing 15–128 Unicode code points. Login continues to accept existing shorter passwords and limits input to 1,024 code points. An unusually long legacy password exceeding that login bound will not authenticate; such credentials require a separately controlled recovery process. Password hashes retain the existing `salt:hash` encoding; password hashing and verification use asynchronous scrypt. The application does not reset or migrate existing passwords.

Before the backend listens, startup verifies a writable transaction-capable replica set or sharded topology, all thirteen required unique indexes, valid non-lagging Payment and Maintenance identifier counters, and canonical H01/Room/Bed/Allotment consistency. It does not create or repair indexes, counters, or housing data. Existing databases require the reviewed data/index transition described in [HOUSING_MIGRATION.md](backend/HOUSING_MIGRATION.md) before startup; no migration is run automatically. See [DEPLOYMENT.md](DEPLOYMENT.md) and the counter guide for other deployment prerequisites.
