# Reporting API

The authenticated reporting API is mounted at `/api/reports`. Reports use current canonical models and return `Cache-Control: no-store` responses.

## Access

| Route | Admin | University Management |
| --- | --- | --- |
| `GET /financial` | Aggregate and category totals | Aggregate only |
| `GET /financial/details` | Bounded liability detail | Denied |
| `GET /operational` | Aggregate and per-hostel current inventory | Institution-wide aggregate only |
| `GET /operational/details` | Bounded room inventory detail | Denied |
| `GET /export?type=financial\|operational` | Filtered bounded CSV | Filtered aggregate CSV |

All other roles are denied. These endpoints are read-only. Complaint records are not queried or included.

## Filters and date boundaries

Supported query filters are `academicSessionId`, `hostelId`, `from`, and `to`, as applicable to a report. IDs must be 24-character ObjectIds and dates must be valid `YYYY-MM-DD` calendar dates. Date ranges use Asia/Karachi calendar days: `from` is inclusive at local midnight and `to` includes its full local calendar day through an exclusive next-day boundary.

Current room/bed inventory and current fee balances remain current-state measures; a date filter does not turn them into historical snapshots. Application, renewal and maintenance status summaries use their stored submission/creation timestamps. Transfer records have no canonical session or hostel field. Applications can be filtered by preferred Hostel, which is a request preference rather than an actual historical assignment. Hostel filtering is rejected for financial records because liabilities and settlements do not store an assessed Hostel reference. Filters are never inferred from current Student accommodation, legacy session strings, or unrelated history. Unassociated session references are counted and disclosed.

## Financial definitions

Financial PKR totals use integer paisa from `FeeLiability` and `fee_settlement` Payment records only. Current assessed, settled, outstanding and overdue balances come from liability snapshots and their persisted settled balance. Current gross collected sums all managed settlement amounts; reversed is the subset whose status is Reversed; net is gross less reversed. The collection rate is net collected divided by assessed, expressed as a percentage; it is zero when assessed is zero. Outstanding is assessed less settled; overdue is the outstanding balance for liabilities whose due date is before the current Asia/Karachi calendar date.

Period receipt activity is grouped by `receivedAt`; period reversals are grouped separately by `reversal.reversedAt`. Current balances are not limited by this period filter. Legacy Payment rows are returned separately using their stored date and numeric amount. Their historical unit is unspecified, so they are not converted to PKR or included in canonical totals. Session filtering applies only where the record stores a canonical `academicSessionId`; legacy/unassociated data is identified separately.

## Operational definitions and limitations

Current inventory groups active named Beds through their canonical Room and Hostel references. Occupied capacity counts active allotments; unresolved room occupancy withholds otherwise available named Beds from the allocatable count. Maintenance Beds reduce free Room capacity. The report exposes free capacity separately from immediately allocatable named Beds. Applications, renewals and transfers are grouped by their stored status; current Students and accommodation are not backdated by a report date filter. No historic Hostel or session association is inferred where the source record lacks one. Existing Maintenance reporting remains a status-only aggregate; issue text, notes, complainant details, and unrelated personal records are excluded.

CSV output is bounded to 5,000 rows, quotes cell content, and prefixes formula-like values to reduce spreadsheet formula injection. Exports use the same authorization and supported filters as their corresponding summary. Admin-only detailed endpoints are bounded to 100 records per page and project only report fields; they omit credentials, private bank references, complaint information and unnecessary personal fields.

No report-specific indexes are introduced in this implementation. Canonical detail joins use existing identity and housing indexes where available; some cross-module status/session aggregations can scan their source collections. Review query plans against observed production data volume and add guarded indexes if scale warrants it.

## H.8 final regression evidence

Reporting integration coverage was included in the final serial suite: **120/120 passed**, native exit code **0**. The suite exercises financial reconciliation, supported filters, role projections, CSV bounds/formula protection, legacy Payment separation, confidential-field exclusion, and concurrent settlement/report reads. This does not establish production-scale query performance; inspect query plans and representative data volumes before deployment.

## H.5.2 verification

The targeted reporting integration command completed with **5/5 tests passing and native exit code 0** against the isolated `hms_test_integration` replica set. It verified independent fee totals, local-date boundaries, current versus period values, legacy isolation, current inventory and workflow counts, Admin/University Management permissions, confidential-field exclusion, CSV safety, and concurrent settlement/report reconciliation. The focused reporting offline tests passed **12/12**. Post-run inspection confirmed all 33 required indexes and identity, counter and transaction readiness; migration metadata remained complete; fixture-owned business collections were empty; the pre-existing Activity remained; and payment/maintenance counters remained valid at 529/355. The integration harness creates H01 only as a temporary fixture, so no active H01 remains after cleanup.
