# Requirements traceability matrix

**Trace labels:** `ORIG-*` refer to source-derived requirements defined in the
[final SRS](SRS.md), not original author IDs. `AP-*` identifies approved later
policies. Evidence refers to historical results supplied or recorded in the
repository; tests were not rerun for this documentation task.

`Complete` means implementation and available stated evidence align with the
requirement at project scope; it is not production certification. `Partial`
means a known limitation remains. `Unverified` means the evidence does not
establish the requirement. `Deferred` means explicitly excluded or awaiting a
separate decision.

| ID | Original source and location | Requirement | Implementation (representative files) | API / interface | Verification evidence | Status |
| --- | --- | --- | --- | --- | --- | --- |
| ORIG-FR-01 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5; `design:design/uml_diagrams/use_case_diagram.pdf` | Authenticate and authorize by role | `backend/controllers/authController.js`, `backend/middleware/authMiddleware.js`, `backend/models/AuthSession.js` | `/api/auth`; shared React auth context and guarded routes | H.8 historical suites; I.2 backend 11/11 focused, integration 9/9, frontend 14/14; 35 indexes | Complete |
| ORIG-FR-02 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.1 | Student profile and own records | `backend/models/Student.js`, `backend/controllers/studentController.js` | `/api/students`, `/api/allotments/me`, fees/receipts; student pages | H.8 433/120/108 historical; no current rerun | Complete |
| ORIG-FR-03 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §§1.5.1, 2.2; `design:design/data_flow_diagram/level_0_dfd.pdf` | Submit and track applications | `backend/models/HostelApplication.js`, `backend/controllers/applicationController.js` | `/api/applications`, `/track`; Applications/PublicApplications | H.8 integration 120/120 historical | Complete |
| ORIG-FR-04 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.2; `design:design/uml_diagrams/use_case_diagram.pdf` | Staff verify and decide applications | application controller and identity-claim utilities | application review/decision routes; Applications | H.8 historical integration | Complete |
| ORIG-FR-05 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.2; `main:docs/01-project_overview/assumptions_constraints.pdf` §2.6 | Manage housing inventory | `backend/models/Hostel.js`, `Room.js`, `Bed.js`, allotment controller | `/api/hostels`, `/api/rooms`, `/api/beds`; Rooms | H.8 historical integration; approved browser reports | Complete |
| ORIG-FR-06 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.6; `design:design/database_design/erd_diagram.pdf` | Safe allocation and preserved history | `Allotment.js`, `utils/allotments.js`, housing readiness | `/api/allotments`; Rooms, Students, CheckIn | H.8 historical integration; standalone backup rehearsal is not transaction evidence | Complete |
| ORIG-FR-07 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.2; `design:design/uml_diagrams/sequence_diagrams/student_checkout.pdf` | Record check-in/out | `CheckInRecord.js`, `checkInController.js` | `/api/checkin`; CheckIn | H.8 historical integration | Complete |
| ORIG-FR-08 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.1; `design:design/uml_diagrams/use_case_diagram.pdf` | Renewal request workflow | `RenewalRequest.js`, renewal controller/lifecycle | `/api/renewals`; Renewals | Targeted renewal/concurrency integration and H.8 historical results | Complete |
| ORIG-FR-09 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §§1.5.1–1.5.2; `design:design/uml_diagrams/sequence_diagrams/complaint_management.pdf` | Student complaints and management handling | `Complaint.js`, complaint controller/routes | `/api/complaints`; Complaints | Complaint integration reported within H verification; owner-reported browser acceptance | Complete |
| ORIG-FR-10 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.3; `design:design/uml_diagrams/sequence_diagrams/visitor_management.pdf` | Visitor entry/exit linked to residents | `VisitorVisit.js`, visitor controller/routes | `/api/visitors`; Visitors | Visitor concurrency/host lookup integration historically reported; owner-reported browser acceptance | Complete |
| ORIG-FR-11 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.2; `main:docs/01-project_overview/assumptions_constraints.pdf` §2.6; `design:design/uml_diagrams/sequence_diagrams/fee_payment.pdf` | Record/review fees | `FeeStructure.js`, `FeeLiability.js`, managed Payment fields | `/api/fees`, `/api/payments`; Fees/Payments | Financial integration and H.8 historical suite | Complete |
| ORIG-FR-12 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §§1.5.1–1.5.2; `design:design/uml_diagrams/use_case_diagram.pdf` | Relevant notices | `Notice.js`, notice controller/routes | `/api/notices`; Notices and Student Dashboard | Notice integration historically reported; owner-reported browser acceptance | Complete |
| ORIG-FR-13 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §1.5.2; `main:srs/services/report-service.pdf` (proposed) | Hostel administration reports | reporting controller and aggregations | `/api/reports`; Reports/Dashboard | Reporting integration historically reported; no performance benchmark | Partial |
| ORIG-FR-14 | `main:docs/01-project_overview/purpose_scope_objectives.pdf` §§1.4.2, 2.1–2.2 | Accurate central records/reduced paperwork | domain models, transactions, Activity, readiness | cross-module | H.8 historical suite; integrity safeguards; no quantified paperwork study | Partial |
| ORIG-NFR-01 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.4 | Security, validation, sessions, backup, audit | auth/session middleware, controllers, Activity, deployment docs | cross-cutting | I.2 targeted/integration; encrypted archive decrypt verified but restoration untested | Partial |
| ORIG-NFR-02 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.4 | Pages/search respond quickly | indexed query paths and bounded pagination | cross-cutting | No load/performance measurements available | Unverified |
| ORIG-NFR-03 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.4 | Usable, responsive UI | React/Tailwind pages and shared components | all implemented pages | Owner-confirmed desktop resizing and collapsible navigation; tablet/mobile not accepted here | Partial |
| ORIG-NFR-04 | `main:docs/01-project_overview/assumptions_constraints.pdf` §§2.4, 2.6 | Integrity and allotment history | unique/partial indexes, transactions, canonical readiness | housing and finance APIs | H.8 historical integration; 35 indexes at I.2 checkpoint | Complete |
| ORIG-NFR-05 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.4 | Modular/documented design | controllers, models, services, tests, docs | architecture | Source review and delivered docs; maintainability not independently measured | Partial |
| ORIG-NFR-06 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.4 | Availability during critical periods | deployment/runbook provisions | deployment | No availability/SLA exercise | Unverified |
| ORIG-NFR-07 | `main:docs/01-project_overview/assumptions_constraints.pdf` §2.6 | Expandable inventory/capacity | Hostel/Room/Bed relationships and capacity checks | inventory/allotment APIs | Housing integration historically passed; scale not benchmarked | Partial |
| ORIG-NFR-08 | `main:docs/01-project_overview/assumptions_constraints.pdf` §§2.4, 2.6 | Privacy and authorized decisions | role checks, projections, ownership, audit redaction | cross-cutting | Offline and integration evidence; no independent penetration assessment | Partial |
| AP-AUTH-01 | Server-side revocation, 30-minute idle and 7-day absolute expiry | `AuthSession.js`, `authSessions.js`, auth middleware/controller | login/logout and authenticated routes | I.2 11/11 offline, 9/9 integration; concurrent-session coverage; owner-confirmed login, revocation, audit, independent-session, activity-update, and absolute-expiry acceptance | Complete |
| AP-ACADEMIC-01 | Single Active canonical session, immutable history | `AcademicSession.js`, academic session controller | `/api/academic-sessions` | Targeted session integration reported | Complete |
| AP-FEE-01 | PKR paisa ledger, idempotent settlement and accounting reversal | Fee models and payment controller | `/api/fees`, `/api/payments` | Financial integration reported | Complete |
| AP-RENEW-01 | Renewal requests extend same allotment | renewal model/controller | `/api/renewals` | Renewal concurrency integration reported | Complete |
| AP-TRANSFER-01 | Approval atomically moves canonical allotment | transfer model/controller/allotment service | `/api/transfers` | Transfer integration and targeted Student projection regression reported | Complete |
| AP-VISITOR-01 | Host-eligible visit lifecycle and privacy | `VisitorVisit.js`, visitor controller | `/api/visitors` | Visitor integration reported; owner-reported browser acceptance | Complete |
| AP-NOTICE-01 | Audience-filtered plain-text notice lifecycle | `Notice.js`, notice controller | `/api/notices` | Notice integration reported; owner-reported browser acceptance | Complete |
| AP-COMPLAINT-01 | Private management notes, Student-visible history | `Complaint.js`, complaint controller | `/api/complaints` | Complaint integration reported; owner-reported browser acceptance | Complete |
| AP-COMPLAINT-02 | Configurable deadlines and reasoned extensions | complaint lifecycle/controller, countdown utility | `/api/complaints`; Complaints | J.4 focused integration; J.6 owner-reported online acceptance | Complete |
| AP-NOTICE-02 | Precise expiry and local countdown | notice lifecycle/controller, countdown utility | `/api/notices`; Notices | J.4 focused integration; J.6 owner-reported online acceptance | Complete |
| AP-SERVICE-01 | Hostel catalogue and transactional service requests | `HostelService.js`, `ServiceRequest.js`, service controllers | `/api/hostel-services`, `/api/service-requests`; Hostel Services | J.4 focused integration; J.5 owner-reported 39/39 indexes; J.6 online acceptance reported | Complete |
| AP-POSITION-01 | Descriptive institutional positions without permission escalation | `User.js`, account controller, institutional positions utility | `/api/accounts`, `/api/auth`; Provost and profile | J.4 focused integration; J.6 owner-reported online acceptance | Complete |
| AP-REPORT-01 | Role-scoped reports and safe exports | reporting controller/utilities | `/api/reports` | Reporting integration reported; performance limits remain unmeasured | Partial |
| OUT-01 | Online payment gateway | None (explicit original exclusion) | None | Scope source explicitly excludes gateway; no gateway tests | Not Applicable |
| OUT-02 | Native mobile application, biometric, smart card, QR pass, mess billing, inventory management | None (explicit initial-scope exclusions) | None | Original scope exclusions | Not Applicable |

## Evidence interpretation

The historical H.8 counts, I.2 targeted results, and final I.4.4 evidence are
summarized in [UAT_AND_EVIDENCE.md](UAT_AND_EVIDENCE.md). The owner supplied
final counts of 448/448 backend offline, 129/129 integration, 114/114 frontend,
and 691/691 combined, with TypeScript and build passing. The completed-state
migration corrections passed 18/18 focused tests. The combined regression was
not rerun after those later corrections. None of these suites was rerun for
this documentation update. Owner-confirmed browser/Compass results are
identified as such, not independent verification. Backup integrity and
authenticated decryption do not prove successful restoration.

The owner reports a live Vercel Hobby deployment at the frontend and backend
URLs in [UAT_AND_EVIDENCE.md](UAT_AND_EVIDENCE.md), a prepared Atlas
`hms_academic_demo` database with 35 required indexes, shared Upstash rate
limiting, and successful functional, role-based, mobile, and public-access
checks. This is owner-reported deployment/acceptance evidence, not independent
verification. Temporary unrestricted Atlas IP access, unverified populated
cloud backup/restoration, and unprovided acceptance edge-case details remain
limitations; the live deployment does not change the requirements compliance
statuses above or establish production readiness. J.5.3 subsequently reported
39/39 required indexes and preserved document fingerprints; J.6 reports
successful online supervisor acceptance. See the evidence record.
