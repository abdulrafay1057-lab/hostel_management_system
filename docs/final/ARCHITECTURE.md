# Architecture and implemented modules

## System structure

The implementation uses a browser-based React, TypeScript, Vite, and Tailwind
single-page application; an Express REST API; and Mongoose models on a MongoDB
replica set or sharded deployment. The frontend calls the API through a typed
client and shared authentication context. Express routes apply authentication
and role middleware before controllers. Controllers validate request intent,
invoke domain lifecycle and persistence utilities, select safe response
projections, and return the established API error shape. Mongoose models define
schema validation and index declarations. Startup checks required database
readiness before opening the listener.

## Module inventory

| Module | Main backend domain | API prefix | Main frontend |
| --- | --- | --- | --- |
| Authentication and identity | User, Student, IdentityClaim, AuthSession, RegistrationCode | `/api/auth`, `/api/accounts` | Login, account management, profile/auth context |
| Students and housing | Student, Hostel, Room, Bed, Allotment, CheckInRecord | `/api/students`, `/api/hostels`, `/api/rooms`, `/api/beds`, `/api/allotments`, `/api/checkin` | Students, Rooms, CheckIn, MyProfile |
| Admissions and sessions | HostelApplication, AcademicSession | `/api/applications`, `/api/academic-sessions` | PublicApplications, Applications, AcademicSessions |
| Renewal and transfer | RenewalRequest, TransferRequest | `/api/renewals`, `/api/transfers` | Renewals, Transfers |
| Finance | FeeStructure, FeeLiability, managed and legacy Payment records, IdentifierCounter | `/api/fees`, `/api/payments` | Fees, Payments |
| Visitor operations | VisitorVisit | `/api/visitors` | Visitors |
| Notices and complaints | Notice, Complaint | `/api/notices`, `/api/complaints` | Notices, Complaints, Student Dashboard |
| Maintenance and audit | MaintenanceTicket, Activity | `/api/maintenance`, `/api/activity` | Maintenance, Activity |
| Reports | Aggregations over domain collections | `/api/reports` | Reports, Dashboard |

Detailed route methods and role policy remain in backend route/controller
source and the module-specific runbooks; this table is a navigation map, not a
second authorization specification.

## Reused design and integrity patterns

- **Layered request handling:** routes/middleware → controllers → domain
  lifecycle or persistence utilities → Mongoose models. Frontend pages use the
  shared typed API and authentication context rather than direct database
  access.
- **Lifecycle state machines:** AcademicSession, applications, allotments,
  renewal/transfer requests, visitors, notices, and complaints validate
  permitted state changes in domain utilities/controllers. Terminal states and
  server-owned metadata are enforced at mutation boundaries.
- **Transaction boundary around a business operation:** multi-document
  changes and mandatory Activity logging share a MongoDB session. A required
  audit failure aborts the business operation. Transaction-capable topology is
  a startup prerequisite.
- **Conditional writes and write fencing:** state/ownership predicates and
  shared Student/Room/Bed/Allotment/session or account fences serialize races;
  duplicate or stale requests return conflict/error outcomes rather than
  claiming success.
- **Database constraints as the concurrency arbiter:** compatible unique and
  partial indexes enforce canonical identity, one active allotment, and
  pending workflow constraints. Index declarations do not create indexes;
  guarded preparation and startup verification are separate operations.
- **Canonical references with compatibility projections:** new housing and
  session relationships use ObjectIds. Legacy string snapshots remain readable
  where the migration policy requires them and are not silently mapped to
  invented history.
- **Explicit ownership and response projections:** Student reads are scoped to
  authenticated ownership; sensitive fields (including complaint internal
  notes) are omitted from unauthorized projections. Pagination and CSV output
  are bounded and sanitized.
- **Fail-closed readiness:** startup validates topology, indexes, counters,
  canonical housing, identity, and AuthSession requirements before listening;
  it does not migrate or repair data automatically.

## Data relationship notes

`User.studentId` optionally links an account to one Student. Hostel contains
Rooms; Rooms contain Beds; Students have zero or one current Active Allotment
but may retain historical allotments. Renewal references the existing
Allotment. Transfer references its source Allotment and destination Bed.
Applications, Allotments, Renewals, FeeStructures, and FeeLiabilities may
reference AcademicSession where the record was created through the canonical
workflow; legacy strings remain intact without automatic backfill. A
FeeLiability snapshots its assessed amount and owns managed settlements stored
as Payment records; legacy Payments remain distinguishable. Visitor visits and
Complaints belong to a Student. Complaints keep Student-visible communication
separate from confidential internal notes. All authored workflows may have
Activity audit records tied to their actor and resource.

See [the ERD](DIAGRAMS.md#erd-and-database-relationships) for the logical
relationships and each backend model for concrete optionality and index
definitions.
