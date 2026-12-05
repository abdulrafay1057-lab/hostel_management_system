# Identifier counter deployment prerequisite

Payment and maintenance identifiers use the `IdentifierCounter` collection with
atomic `$inc` allocation. The application does not create, upsert, or repair
counter documents. Before enabling payment creation or maintenance ticket
creation, an operator must provision these two documents and preserve them in
backups:

| `_id` | Generated format | Initial `sequence` |
| --- | --- | --- |
| `payment` | `TX-` plus a number, starting at `TX-1043` | `max(0, highest existing numeric TX suffix - 1042)` |
| `maintenance` | `MR-` plus a number, starting at `MR-32` | `max(0, highest existing numeric MR suffix - 31)` |

For example, with no prior `TX-` records and no prior `MR-` records, initialize
`payment.sequence` and `maintenance.sequence` to `0`. The first allocations
then produce `TX-1043` and `MR-32`. Checkout damage tickets use the same
`maintenance` counter as ordinary maintenance requests.

## Initialize-once deployment procedure

For an existing installation, complete this procedure before enabling payment
or maintenance writes:

1. Stop or quiesce all payment and maintenance writes, including checkout
   operations that may create damage tickets.
2. Determine the highest existing valid numeric suffix separately for payment
   IDs (`TX-`) and maintenance IDs (`MR-`). Do not use document counts:
   deleted records or custom IDs can make counts lower than previously issued
   suffixes.
3. Initialize the `payment` and `maintenance` counter documents exactly once,
   using the formulas in the table above, before enabling writes.
4. Verify both stored counter values and confirm that the next generated IDs
   follow the respective highest existing suffixes. For an empty history, the
   next IDs must be `TX-1043` and `MR-32`.
5. Enable writes only after this verification succeeds.
6. Never reset, replace, or reinitialize either counter after live allocation
   begins.
7. Treat missing, invalid, or incorrectly initialized counters as a deployment
   blocker. Repair them only through a controlled maintenance procedure while
   writes are quiesced; do not enable creation while they are invalid.
8. Never bypass the allocator or use record counting as a fallback.

Checkout damage tickets share the `maintenance` counter with ordinary
maintenance requests. Their counter increment participates in the checkout
MongoDB transaction, so allocation rolls back if that transaction aborts.

Counter documents must exist before the server accepts creation operations.
Startup now checks that both documents exist, their `sequence` values are
nonnegative safe integers, and neither is behind the highest existing valid
numeric suffix in its identifier series. Startup is read-only: it does not
create, increment, reset, replace, or repair counters. A missing, invalid, or
lagging counter blocks startup; resolve it through the controlled deployment
procedure while writes are quiesced, then restart. Never enable identifier
writes with a counter that fails readiness.

Payment suffixes are compared numerically against the `TX-` series and
maintenance suffixes numerically against the `MR-` series; string/lexicographic
ordering is not used. Unsafe numeric suffixes and sequences that cannot produce
a safe next identifier block startup. Checkout damage tickets are included in
the maintenance suffix scan and share the same counter. The counter's `_id`
uses MongoDB's required unique `_id_` index; the application does not create or
alter indexes.

If a transaction is active, the increment uses that same session and rolls back
with the business operation. Nontransactional payment and maintenance creation
may leave a gap if the later insert fails; allocated identifiers are never
reused.
