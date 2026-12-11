# Editable system diagrams

These Mermaid source blocks are editable in Markdown-compatible Mermaid
renderers. They describe the implemented architecture at a logical level;
they are not deployment-network diagrams or formal UML validation artifacts.
Historical diagrams remain preserved on the `design` branch. The diagrams
below omit the original DFD's payment gateway because gateway processing is an
explicit scope exclusion; staff-recorded fee settlements are in scope.

## Three-tier architecture

```mermaid
flowchart TB
  subgraph Presentation[Presentation tier]
    Browser[Browser]
    SPA[React + TypeScript + Vite SPA<br/>Role-aware routes, typed API client]
    Browser --> SPA
  end
  subgraph Application[Application tier]
    API[Express REST API]
    Auth[JWT + AuthSession middleware]
    Domain[Controllers, lifecycle utilities, validation]
    Tx[MongoDB transaction and Activity services]
    Ready[Startup readiness gates]
    API --> Auth --> Domain
    Domain --> Tx
    Ready --> API
  end
  subgraph Data[Data tier]
    Mongo[(MongoDB replica set or sharded cluster)]
    Collections[Domain collections + indexes + counters]
    Mongo --> Collections
  end
  SPA -->|HTTPS JSON / Bearer token| API
  Tx --> Mongo
  Ready --> Mongo
```

## ERD and database relationships

```mermaid
erDiagram
  STUDENT ||--o| USER : linked_account
  USER ||--o{ AUTH_SESSION : owns
  USER ||--o{ ACTIVITY : acts
  STUDENT o|--o{ HOSTEL_APPLICATION : linked_applicant
  USER ||--o{ HOSTEL_APPLICATION : applicant_actor
  ACADEMIC_SESSION o|--o{ HOSTEL_APPLICATION : canonical_session
  HOSTEL ||--o{ ROOM : contains
  ROOM ||--|{ BED : inventories
  STUDENT ||--o{ ALLOTMENT : history
  BED ||--o{ ALLOTMENT : assigned_history
  ROOM ||--o{ ALLOTMENT : room_projection
  ACADEMIC_SESSION o|--o{ ALLOTMENT : session
  ALLOTMENT ||--o{ RENEWAL_REQUEST : renewed_by
  ALLOTMENT ||--o{ TRANSFER_REQUEST : transfer_source
  BED ||--o{ TRANSFER_REQUEST : transfer_destination
  STUDENT ||--o{ RENEWAL_REQUEST : requests
  STUDENT ||--o{ TRANSFER_REQUEST : requests
  ACADEMIC_SESSION ||--o{ RENEWAL_REQUEST : requested_session
  ACADEMIC_SESSION ||--o{ FEE_STRUCTURE : configures
  STUDENT ||--o{ FEE_LIABILITY : assessed
  ACADEMIC_SESSION ||--o{ FEE_LIABILITY : applies
  FEE_STRUCTURE ||--o{ FEE_LIABILITY : source_snapshot
  FEE_LIABILITY ||--o{ PAYMENT : settled_by
  STUDENT ||--o{ PAYMENT : legacy_or_settlement
  STUDENT ||--o{ VISITOR_VISIT : host
  STUDENT ||--o{ COMPLAINT : owns
  USER o|--o{ COMPLAINT : assigned_handler
  USER ||--o{ NOTICE : authors
  STUDENT ||--o{ CHECKIN_RECORD : history
  ALLOTMENT o|--o{ CHECKIN_RECORD : canonical_reference
  BED o|--o{ CHECKIN_RECORD : canonical_reference
  STUDENT ||--o{ MAINTENANCE_TICKET : reports
  USER ||--o{ REGISTRATION_CODE : issues
  STUDENT ||--o{ REGISTRATION_CODE : linked_student
  USER o|--o{ IDENTITY_CLAIM : linked_account
  IDENTIFIER_COUNTER {
    string counterName PK
    number sequenceValue
  }
```

Collections with audit/actor fields reference `User`; those lines are omitted
where they would obscure the principal domain relationships. `Payment` stores
legacy payment records separately from managed settlement fields. Historical
session strings remain alongside optional canonical `academicSessionId`
references; no historical mapping is inferred. Active-allotment and pending
request uniqueness are enforced by partial unique indexes. Exact index
definitions and current readiness are maintained in model/readiness code and
the integration guide, not inferred from this conceptual ERD.

## DFD Level 0 — context

```mermaid
flowchart LR
  Student[Student] -->|Application, profile, housing, fee, visit, complaint requests| HMS((QAU HMS))
  HMS -->|Status, allotment, notices, fees, receipts, history| Student
  Admin[Admin] -->|Configuration, review, operational and financial actions| HMS
  HMS -->|Queues, dashboards, reports, audit outcomes| Admin
  Warden[Warden] -->|Housing and workflow decisions| HMS
  HMS -->|Queues and operational summaries| Warden
  Office[Office Staff] -->|Authorized operational and settlement actions| HMS
  HMS -->|Liabilities, receipts, read-only queues| Office
  Security[Security Staff] -->|Visitor registration and transitions| HMS
  HMS -->|Limited visitor queue and outcomes| Security
  Management[University Management] -->|Aggregate report request| HMS
  HMS -->|Aggregate institutional reports| Management
  HMS <-->|Persisted records and transactions| DB[(MongoDB)]
```

## DFD Level 1 — major processes and stores

```mermaid
flowchart LR
  S[Student] --> P1[1. Authenticate and manage identity]
  A[Admin / Warden] --> P2[2. Review applications and manage sessions]
  P1 <--> D1[(Users, Students, Claims, AuthSessions)]
  P2 <--> D2[(Applications, AcademicSessions)]
  P2 <--> D3[(Hostels, Rooms, Beds, Allotments)]
  S --> P3[3. Request or view accommodation]
  P3 <--> D3
  P3 <--> D4[(Renewals, Transfers)]
  S --> P4[4. View fees and submit requests]
  P4 <--> D5[(FeeLiabilities, Payments)]
  O[Office Staff] --> P5[5. Record authorized settlement]
  P5 <--> D5
  SEC[Security Staff] --> P6[6. Record visitor lifecycle]
  P6 <--> D6[(VisitorVisits)]
  S --> P7[7. Notices and complaints]
  M[Admin / Warden] --> P7
  P7 <--> D7[(Notices, Complaints)]
  P8[8. Reporting and dashboard projections] --> D2
  P8 --> D3
  P8 --> D5
  P8 --> D6
  P8 --> D8[(Maintenance, Check-ins, Activities)]
  P8 --> OUT[Role-projected reports / bounded CSV]
  P1 --> ACT[(Activity audit)]
  P2 --> ACT
  P3 --> ACT
  P4 --> ACT
  P5 --> ACT
  P6 --> ACT
  P7 --> ACT
```

## UML class diagram (domain view)

```mermaid
classDiagram
  class User {
    +ObjectId id
    +string role
    +boolean isActive
    +ObjectId studentId
  }
  class Student {
    +ObjectId id
    +string registrationNumber
    +boolean isArchived
  }
  class AuthSession {
    +ObjectId userId
    +string sessionIdHash
    +Date lastActivityAt
    +Date expiresAt
    +Date revokedAt
  }
  class AcademicSession {
    +string name
    +Date startDate
    +Date endDate
    +Status status
  }
  class Hostel {
    +string code
    +string name
    +Status status
  }
  class Room {
    +ObjectId hostelId
    +string number
    +number capacity
    +Status status
  }
  class Bed {
    +ObjectId roomId
    +string label
    +OperationalState state
  }
  class Allotment {
    +ObjectId studentId
    +ObjectId roomId
    +ObjectId bedId
    +Status status
    +Date accommodationEndDate
  }
  class HostelApplication {
    +ObjectId studentId
    +ObjectId academicSessionId
    +Status status
  }
  class RenewalRequest {
    +ObjectId studentId
    +ObjectId allotmentId
    +ObjectId academicSessionId
    +Status status
  }
  class TransferRequest {
    +ObjectId studentId
    +ObjectId sourceAllotmentId
    +ObjectId destinationBedId
    +Status status
  }
  class FeeStructure {
    +ObjectId academicSessionId
    +number amountPaisa
    +string currency
  }
  class FeeLiability {
    +ObjectId studentId
    +ObjectId academicSessionId
    +number assessedPaisa
    +number settledPaisa
  }
  class Payment {
    +string recordType
    +number amountPaisa
    +string transactionId
    +ObjectId feeLiabilityId
  }
  class VisitorVisit {
    +ObjectId studentId
    +string status
    +Date checkedInAt
    +Date checkedOutAt
  }
  class Notice {
    +string status
    +string audienceType
    +Date publishedAt
    +Date expiresAt
  }
  class Complaint {
    +ObjectId studentId
    +ObjectId assignedTo
    +string status
    +Resolution[] resolutions
  }
  class Activity {
    +ObjectId actorId
    +string action
    +ObjectId resourceId
    +Date createdAt
  }
  class MaintenanceTicket {
    +ObjectId studentId
    +string status
    +string ticketId
  }
  class CheckInRecord {
    +ObjectId studentId
    +ObjectId allotmentId
    +ObjectId bedId
  }
  class RegistrationCode {
    +ObjectId studentId
    +ObjectId createdBy
    +Date expiresAt
  }
  class IdentityClaim {
    +string claimType
    +string ownerKey
    +ObjectId linkedUserId
  }
  class IdentifierCounter {
    +string counterName
    +number sequenceValue
  }

  Student "1" --> "0..1" User : linked_account
  User "1" --> "0..*" AuthSession
  User "1" --> "0..*" Activity
  Hostel "1" --> "0..*" Room
  Room "1" --> "1..*" Bed
  Student "1" --> "0..*" Allotment
  Bed "1" --> "0..*" Allotment : history
  Student "1" --> "0..*" HostelApplication
  AcademicSession "1" --> "0..*" HostelApplication
  Allotment "1" --> "0..*" RenewalRequest
  Allotment "1" --> "0..*" TransferRequest : source
  Bed "1" --> "0..*" TransferRequest : destination
  AcademicSession "1" --> "0..*" FeeStructure
  FeeLiability "1" --> "0..*" Payment
  Student "1" --> "0..*" VisitorVisit
  Student "1" --> "0..*" Complaint
```

## Use cases by institutional role

```mermaid
flowchart LR
  Student([Student])
  Admin([Admin])
  Warden([Warden])
  Office([Office Staff])
  Security([Security Staff])
  Mgmt([University Management])
  Staff([General / legacy Staff])
  subgraph HMS[QAU HMS use cases]
    Own[View own profile and records]
    Apply[Submit and track application]
    Housing[View housing and request renewal / transfer]
    Fee[View own fees and receipts]
    Visit[Pre-register / view own visits]
    Complaint[Submit and follow own complaint]
    Inventory[Manage inventory and allotments]
    Decision[Review applications, renewals and transfers]
    Finance[Configure fees, assess, reverse and detailed reports]
    Settle[Record fee settlement]
    VisitorOps[Manage visitor check-in/out]
    Notice[Publish and archive notices]
    ComplaintOps[Investigate confidential complaints]
    ReadOps[Read authorized operational records]
    Aggregate[View aggregate reports]
  end
  Student --> Own
  Student --> Apply
  Student --> Housing
  Student --> Fee
  Student --> Visit
  Student --> Complaint
  Admin --> Inventory
  Warden --> Inventory
  Admin --> Decision
  Warden --> Decision
  Admin --> Finance
  Admin --> Settle
  Office --> Settle
  Admin --> VisitorOps
  Warden --> VisitorOps
  Security --> VisitorOps
  Admin --> Notice
  Warden --> Notice
  Admin --> ComplaintOps
  Warden --> ComplaintOps
  Office --> ReadOps
  Staff --> ReadOps
  Admin --> Aggregate
  Mgmt --> Aggregate
```

The diagram is a high-level capability map. It does not grant General/legacy
Staff universal access; each supported route remains explicit. Office Staff,
Security Staff, and University Management have the narrower permissions
described in [Security and roles](SECURITY_AND_ROLES.md).

## Authentication sequence

```mermaid
sequenceDiagram
  actor U as User
  participant UI as React client
  participant API as Auth API
  participant DB as MongoDB
  U->>UI: Submit credentials
  UI->>API: POST /api/auth/login
  API->>DB: Validate account and identity; transaction
  API->>DB: Create AuthSession(hash), write Activity
  DB-->>API: Commit
  API-->>UI: Bearer JWT (7-day absolute expiry)
  UI->>API: Authenticated request
  API->>DB: Validate session/revocation/idle window; advance activity
  DB-->>API: Authorized or expired/revoked
  API-->>UI: Resource response or 401
  U->>UI: Logout
  UI->>API: POST /api/auth/logout with Bearer token
  API->>DB: Revoke current AuthSession + Activity transaction
  API-->>UI: Logout result; client clears matching session
```

## Hostel application sequence

```mermaid
sequenceDiagram
  actor S as Student / Applicant
  actor Admin as Admin / Warden reviewer
  participant UI as Application UI
  participant API as Application API
  participant DB as MongoDB
  S->>UI: Submit application for current session
  UI->>API: POST /api/applications
  API->>DB: Validate active session and canonical identity
  API->>DB: Persist application and required audit/claim changes
  DB-->>API: Commit
  API-->>UI: Reference and status
  Admin->>API: Verify/review and decide
  API->>DB: Conditional transactional update + identity claims + Activity
  DB-->>API: Commit or conflict
  API-->>Admin: Decision result
```

## Allotment sequence

```mermaid
sequenceDiagram
  actor A as Admin / Warden / authorized operator
  participant UI as Housing UI
  participant API as Allotment API
  participant DB as MongoDB
  A->>UI: Select Student and available canonical Bed
  UI->>API: POST /api/allotments with canonical IDs
  API->>DB: Start transaction; verify Student, Room, Bed and capacity
  API->>DB: Fence shared Bed/Room, create active Allotment, update projection, Activity
  DB-->>API: Commit or unique/conflict failure
  API-->>UI: Canonical assignment or conflict
```

## Renewal sequence

```mermaid
sequenceDiagram
  actor S as Student
  actor R as Admin / Warden reviewer
  participant UI as Renewal UI
  participant API as Renewal API
  participant DB as MongoDB
  S->>UI: Request next session and proposed end date
  UI->>API: POST /api/renewals
  API->>DB: Validate own active allotment; insert Pending + Activity
  DB-->>API: Commit
  R->>API: Approve or reject
  API->>DB: Revalidate request/allotment/session; conditional transition
  API->>DB: Extend same allotment (approval), write Activity
  DB-->>API: Commit or conflict
  API-->>R: Decision result
```

## Transfer sequence

```mermaid
sequenceDiagram
  actor S as Student
  actor R as Admin / Warden reviewer
  participant UI as Transfers UI
  participant API as Transfer API
  participant DB as MongoDB
  S->>API: Request destination Bed for own active allotment
  API->>DB: Validate and persist Pending request + Activity
  R->>API: Approve request
  API->>DB: Revalidate source and destination inside transaction
  API->>DB: Release source, allocate destination, preserve session/end date, update Student projection, audit
  DB-->>API: Commit or rollback
  API-->>R: Outcome
```

## Fee settlement sequence

```mermaid
sequenceDiagram
  actor O as Admin / Office Staff
  participant UI as Fees UI
  participant API as Fee API
  participant DB as MongoDB
  O->>UI: Record amount, method, idempotency key
  UI->>API: POST settlement with Idempotency-Key
  API->>DB: Transaction: validate liability, amount and bank reference
  API->>DB: Allocate transaction ID; persist Payment and update paisa balance
  API->>DB: Write Activity in same transaction
  DB-->>API: Commit or rollback all effects
  API-->>UI: Receipt or safe conflict
  Note over API,DB: Legacy Payment records remain excluded from managed ledger totals
```
