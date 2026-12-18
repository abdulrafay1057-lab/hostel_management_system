# Institutional positions

Admin and Warden accounts may optionally carry a descriptive institutional
position. Supported values are Provost, Deputy Provost, Senior Warden,
Warden, Assistant Warden and Resident Warden. Existing accounts have no
position until an Admin explicitly assigns one.

The authorization role remains unchanged. Positions confer no permissions,
scope, hierarchy or session privileges. Only Admin may manage positions.
The account list supports `role` and `institutionalPosition` filters;
include `role=admin` to list Admin accounts. The default staff listing
retains its existing scope.

Use `PATCH /api/accounts/staff/:id/position` with
`{"institutionalPosition":"Warden"}` or `{"institutionalPosition":null}`
to remove a position. Changes require a transactional Activity record.
The existing staff creation endpoint also accepts a position for eligible
roles. Login and current-user responses include the optional label as null
when unassigned. No historical values are inferred.

The field requires no backfill or new index. Existing sessions and identity
claims remain valid. Deploy the backend before clients use the new field.
