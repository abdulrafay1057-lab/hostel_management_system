# QAU HMS — Final Software Requirements Specification

**Version:** 1.0
**Date:** 11 December 2026
**Status:** Final implementation-aligned specification for the delivered academic project.

## 1. Purpose and product scope

QAU HMS is a browser-based hostel administration system. It supports student
admissions and account linking, canonical accommodation inventory and
allotments, academic sessions, renewal and transfer requests, visitor records,
notices, confidential complaints, PKR fee liabilities and settlements, and
operational and financial reporting. It centralizes records and workflow
history while leaving policy decisions with authorized university staff.

This version consolidates requirements visible in the historical project
overview, scope/objectives, assumptions/constraints, and design artifacts, then
records approved implementation policies and known omissions. It does not
claim that every feature was present in the initial SRS.

## 2. Source status and traceability IDs

The `srs` branch README enumerates SRS topics, but the Markdown model/service
and utility files inspected there contain headings/placeholders rather than
full requirements. The `main` branch contains project-overview PDFs; the
`design` branch contains architecture, DFD, ERD, domain, class, use-case,
activity, and sequence PDFs.
Several model/service specifications label themselves proposed drafts; some
cannot be reconciled to the implemented schema. Selected
`main:srs/services/*-service.pdf` files label themselves proposed
specifications and are not treated as approved requirements unless
corroborated by the overview/constraints documents. Original material contains
no stable requirement IDs. Therefore IDs such as `ORIG-FR-01` below are assigned
here solely as stable trace references to the cited original source and section;
they are not represented as IDs authored by the original requirements writer.
The original PDFs and diagrams remain unchanged as historical references.

The historical DFD shows a Payment Gateway, while the original scope document
explicitly lists an online payment gateway as outside initial scope. The
delivered fee module records authorized Cash, Bank Transfer, and Bank Deposit
settlements; it does not integrate an online processor. The final DFD therefore
omits the gateway. This resolves a design contradiction without claiming a new
gateway requirement.

## 3. Original requirements (source-derived)

### 3.1 Functional requirements

IDs are final trace labels, not original IDs.

| ID | Requirement |
| --- | --- |
| ORIG-FR-01 | Users authenticate and receive access appropriate to their institutional role. |
| ORIG-FR-02 | Students maintain permitted profile information and see their own application and accommodation information. |
| ORIG-FR-03 | A Student can submit a hostel application and track its status. |
| ORIG-FR-04 | Authorized staff review, verify, approve, or reject applications. |
| ORIG-FR-05 | Staff manage hostels, rooms, beds, capacity, and availability. |
| ORIG-FR-06 | Staff allocate and maintain student accommodation while preventing duplicate active assignments and preserving history. |
| ORIG-FR-07 | The system records check-in and check-out operations. |
| ORIG-FR-08 | Students can request accommodation renewal and authorized staff process the request. |
| ORIG-FR-09 | Students can submit complaints and track their status; authorized management handles them. |
| ORIG-FR-10 | Security Staff record visitor entry/exit and associate visitors with residents. |
| ORIG-FR-11 | Authorized staff record and review hostel fee/payment information. |
| ORIG-FR-12 | Users receive relevant hostel notices. |
| ORIG-FR-13 | Authorized management can obtain useful hostel administration reports. |
| ORIG-FR-14 | The system maintains accurate, organized student and hostel records and reduces manual paperwork. |

Primary source: `main:docs/01-project_overview/purpose_scope_objectives.pdf`,
§§1.4.2, 1.5.1–1.5.4 and 2.1–2.2; constraints additionally from
`main:docs/01-project_overview/assumptions_constraints.pdf`, §2.6. The
historical use-case and DFD diagrams on `design` are corroborating design
artifacts, not independent normative text. The detailed heading-only SRS
Markdown did not provide additional verifiable requirement text.

### 3.2 Non-functional requirements

| ID | Requirement |
| --- | --- |
| ORIG-NFR-01 | Secure login, password hashing, role-based access, input validation, session management, backups, and audit logs. |
| ORIG-NFR-02 | Common pages and searches should respond quickly; no numeric target is stated. |
| ORIG-NFR-03 | Clear labels, useful validation, simple navigation, and a responsive interface for desktop, laptop, tablet, and mobile. |
| ORIG-NFR-04 | Reliable records; prevent duplicate bed assignments and preserve allotment history. |
| ORIG-NFR-05 | Modular, documented, maintainable design. |
| ORIG-NFR-06 | Service should be available during application and renewal periods; no availability target is stated. |
| ORIG-NFR-07 | Support adding hostels and rooms and multiple students per room within capacity. |
| ORIG-NFR-08 | Protect student privacy and leave official decisions to authorized university staff. |

Source: historical `assumptions_constraints` PDF §§2.4 and 2.6.

### 3.3 Original exclusions

The historical scope explicitly excludes biometric attendance, smart cards,
native mobile applications, mess billing, online payment gateway integration,
QR visitor passes, and inventory management (`purpose_scope_objectives`,
§1.5.4). These remain out of scope unless separately approved. Browser
responsiveness does not imply a native mobile application.

## 4. Approved implementation policies

These are subsequent project-owner-approved policies, not silently attributed
to the original SRS:

- Canonical Hostel/Room/Bed inventory and transactional allotments; legacy
  unresolved occupancy is preserved and blocks unsafe allocation.
- Academic sessions follow `Spring YYYY` / `Fall YYYY` with Draft, Active,
  Closed lifecycle and at most one Active session.
- Renewals extend an existing allotment; transfers atomically replace its bed
  after approval. Both preserve history and require Activity records.
- Fee liabilities snapshot the assessed PKR amount in integer paisa. Authorized
  staff record idempotent cash/bank settlements; Admin may reverse an erroneous
  settlement as an accounting correction, not a refund. Legacy Payment records
  remain separate.
- Visitor visits have Pending, Checked In, Checked Out, Denied, and Cancelled
  states; no visitor accounts or government-ID collection.
- Notices are plain text, audience-filtered, and Draft/Published/Archived;
  expiry is evaluated at read time, without a scheduler.
- Complaints are Student-owned; confidential internal notes are management-only
  and separate from Student-visible communication.
- New complaints receive a configurable 48-hour resolution deadline. Admin
  and Warden may extend unresolved deadlines with a reason and audit history.
  Awaiting Student does not pause the deadline; historical complaints without
  deadlines remain unchanged.
- Notice expiry may specify a precise Pakistan-local date and time stored as a
  UTC instant. Readers see active notices only; management retains history.
  Countdowns update locally without polling.
- Hostel Services provides a hostel catalogue and Student service requests.
  Admin/Warden manage the catalogue and decisions; students use services in
  their verified assigned Hostel. Prices are informational PKR amounts and do
  not create financial liabilities. Requests retain lifecycle history and
  transactional Activity records.
- Admins may assign descriptive Provost, Deputy Provost, Senior Warden, Warden,
  Assistant Warden and Resident Warden positions to eligible Admin/Warden
  accounts. Positions confer no additional authorization or scope.
- Authentication retains Bearer JWTs and seven-day absolute expiry, adds
  server-side session revocation and 30-minute inactivity expiry, and allows
  independent concurrent sessions. Legacy tokens without a session claim are
  rejected.
- MongoDB mutations requiring multiple records/audits use transactions; startup
  fails closed unless topology, indexes, counters, housing, identity, and
  session readiness pass.

Exact role matrix and session details: [Security and roles](SECURITY_AND_ROLES.md).

## 5. Deferred and unverified requirements

The project has no approved numeric performance, availability, or recovery-time
targets. No measured load/availability acceptance is claimed. Online mobile
acceptance is owner-reported; detailed device coverage, encrypted backup
restoration and production deployment controls remain unverified. The global
unique Room number index is retained; whether numbers may repeat across
Hostels is unresolved. The owner reports 39/39 hosted demo indexes ready.
See [UAT and evidence](UAT_AND_EVIDENCE.md).

Formal clause-level traceability is limited by incomplete source SRS text and
proposed/outdated diagrams. No requirement has been invented to fill that gap.
