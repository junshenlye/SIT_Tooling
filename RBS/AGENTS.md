# RBS agent guide

Scope: SIT discussion rooms only. Read-only.

Using the tools:
- Dates `YYYY-MM-DD`, Singapore time, on the hour or half hour.
- For a vague request, ask for date, time range and group size before searching.
- `partial` or `unverified` means the answer is incomplete. Say so.
- Availability is a snapshot, not a reservation. You cannot book; tell the user to book in RBS.

Changing the code:
- New RBS requests go through the allowlist in `core/portal.js` and must be reads.
- Interfaces call `core/index.js` only.
