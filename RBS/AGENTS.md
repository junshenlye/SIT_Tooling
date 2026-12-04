# RBS agent guide

Scope: SIT discussion rooms only. Read-only.

Using the tools:
- Dates `YYYY-MM-DD`, Singapore time, on the hour or half hour.
- For a vague request, ask for date, time range and group size before searching.
- For several slots, use one `rbs_plan_bookings` call, not many searches.
- `partial` or `unverified` means the answer is incomplete. Say so.
- Availability is a snapshot, not a reservation. Nothing is booked; tell the user to book in RBS.

Changing the code:
- RBS is single-threaded: all access goes through `server/service.js` and its queue.
- Interfaces use `client/` only. They never import the session or portal.
- New RBS requests go through the allowlist in `core/portal.js` and must be reads: a task may be repeated after re-login.
