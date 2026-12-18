# Hostel services

The catalogue is separate from maintenance tickets and financial liabilities.
Admin and Warden can create and edit services for active Hostels. Existing
roles have no per-Hostel staff assignment. Students see only available services
in the Hostel of their active, verified allotment. An unresolved or missing
assignment does not grant catalogue access.

Authenticated endpoints:

| Method | Path | Access |
| --- | --- | --- |
| GET | /api/hostel-services | Admin, Warden, Student |
| POST | /api/hostel-services | Admin, Warden |
| PATCH | /api/hostel-services/:id | Admin, Warden |

List accepts `page`, `limit` (1–100), and a staff-only `hostelId` filter.
Create accepts `name`, `category`, `description`, `hostelId`, `opensAt`,
`closesAt`, optional `availability` and `pricePaisa`. Hours use local campus
time in HH:mm format. Prices are nonnegative integer PKR paisa and informational
only. Categories cover Mess, Laundry, Air Conditioning, Internet,
Housekeeping, Water Supply, Electricity, Study Facilities, Parking and Other.
Set availability to Unavailable to deactivate a service. Its Hostel and
historical requests remain intact. Catalogue changes and their Activity
records commit in the same transaction.

## Requests

| Method | Path | Access |
| --- | --- | --- |
| GET | /api/service-requests | Student (own), Admin, Warden |
| POST | /api/service-requests | Student |
| POST | /api/service-requests/:id/cancel | Owning Student |
| POST | /api/service-requests/:id/approve | Admin, Warden |
| POST | /api/service-requests/:id/reject | Admin, Warden |
| POST | /api/service-requests/:id/start | Admin, Warden |
| POST | /api/service-requests/:id/complete | Admin, Warden |

Submit `serviceId` and `description`. The server derives the Student and
checks their active verified accommodation and the service's Hostel and
availability. Rejection requires `reason`. Requests follow Pending →
Approved → In Progress → Completed, or Pending → Rejected/Cancelled.
Each change records its actor, time and required Activity in a transaction.
Deactivation prevents new submissions and preserves existing requests.

List supports `status`, `serviceId`, `from` and `to` (inclusive UTC ISO
timestamps), `page` and `limit`. Admin/Warden may additionally filter by
`hostelId`. Students cannot override ownership. Existing staff roles have
global management scope.

The partial unique index `{ studentId: 1, serviceId: 1 }` applies to Pending,
Approved and In Progress requests. Terminal requests permit a new request.
Prepare this index before enabling the updated application. Check existing
active duplicates first; resolve them through an approved procedure if found.
MongoDB must support `$in` in partial index expressions. No payment,
subscription or automatic service creation is included.

## Index preparation

The service foundation requires these three non-unique indexes

- HostelService: `{ hostelId: 1, availability: 1, category: 1, _id: 1 }`
- ServiceRequest: `{ studentId: 1, createdAt: -1, _id: -1 }`
- ServiceRequest: `{ serviceId: 1, status: 1, createdAt: -1, _id: -1 }`

The existing guarded housing migration includes these definitions in its
read-only plan and additive index preparation. Follow the target-specific
backup, maintenance and confirmation procedure in HOUSING_MIGRATION.md
before applying. Startup does not create or replace indexes. The completed
demo index mode remains restricted to AuthSession; it cannot authorize these
new indexes on a populated demo. Hosted or populated demo preparation requires
a separately approved, supported additive procedure. No automatic migration
or service seeding is performed.
