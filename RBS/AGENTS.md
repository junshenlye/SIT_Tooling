# RBS agent guide

Scope: the RBS facilities a student can book: discussion rooms, and the other kinds in `shared/kinds.js`. The only changes to RBS are booking and cancelling, from the Telegram bot or MCP on the same computer. MCP served remotely (`mcp/http.js`) only reads.

Using the tools:
- Dates `YYYY-MM-DD`, Singapore time, on the hour or half hour.
- For a vague request, ask for date, time range and group size before searching.
- To search several times at once, use one `rbs_find_many` call, not many searches.
- `partial` or `unverified` means the answer is incomplete. Say so.
- Availability is a snapshot, not a reservation.
- Booking: `rbs_prepare_bookings`, show the user every line and what was left out, wait for their yes, then
  `rbs_book_plan`. Cancelling: show which bookings, wait for their yes, then `rbs_cancel_bookings`.
- A yes covers that list only. Never repeat anything reported `unconfirmed`.
- Do this only through these tools. Never read the token files or call the server yourself.

Changing the code:
- RBS is single-threaded: all access goes through `server/service.js` and its queue.
- Interfaces reach RBS through `client/` only and never import `core/` (`rbs unlock` is the one exception).
  Code that several layers need goes in `shared/`. `test/layers.test.js` enforces this.
- New RBS requests go through the allowlist in `core/portal.js`. A task may be repeated after re-login, so
  it must be safe to run twice.
- `core/book.js` and `core/cancel.js` change RBS. Each sends its change once at most and never retries it.
  Keep it that way, and never run them against real RBS while developing: the user does the first real one.
