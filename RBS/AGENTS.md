# RBS agent guide

Scope: SIT discussion rooms only. Read-only, except booking from the Telegram bot.

Using the tools:
- Dates `YYYY-MM-DD`, Singapore time, on the hour or half hour.
- For a vague request, ask for date, time range and group size before searching.
- For several slots, use one `rbs_plan_bookings` call, not many searches.
- `partial` or `unverified` means the answer is incomplete. Say so.
- Availability is a snapshot, not a reservation. Agents cannot book: tell the user to book from the Telegram bot
  or in RBS. Never try to obtain or use the booking token.

Changing the code:
- RBS is single-threaded: all access goes through `server/service.js` and its queue.
- Interfaces use `client/` only. They never import the session or portal.
- New RBS requests go through the allowlist in `core/portal.js`. A task may be repeated after re-login, so
  they must be reads.
- The one exception is `core/book.js`. It sends the save once at most and never retries it. Keep it that way,
  never call it from tests against real RBS, and never expose it to MCP.
