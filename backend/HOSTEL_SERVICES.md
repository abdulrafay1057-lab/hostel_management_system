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

ServiceRequest stores Student and service references, description, status,
request time and status history. Request endpoints and transitions are
deferred to J.2.2. No service payment or automatic record creation is included.

## Index preparation

Startup requires three additional non-unique indexes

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
