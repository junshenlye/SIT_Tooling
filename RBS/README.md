# RBS

SIT Resource Booking System: find discussion rooms and read your bookings. **Read-only for now; it does not book or cancel.**

    core/   sign-in and RBS reads, shared by both interfaces
    cli/    deterministic command line
    mcp/    MCP server for AI agents
    test/

## Setup

Needs Node.js 22+ and Google Chrome.

    cd RBS
    npm install

## Command line

    node cli/rbs.js login
    node cli/rbs.js find <date> <from> <to> [--duration 60] [--capacity 6] [--building E2,E6]
    node cli/rbs.js room <code> <date> <from> <to>
    node cli/rbs.js bookings [upcoming|pending|past]
    node cli/rbs.js status
    node cli/rbs.js logout

Dates are `YYYY-MM-DD`, times are Singapore time on the hour or half hour. Add `--json` for raw output.

## Agents (MCP)

Point your MCP client at `node /absolute/path/to/RBS/mcp/server.js` and allow at least 300 seconds per tool call, to leave time for sign-in. Tools: `rbs_status`, `rbs_login`, `rbs_find_rooms`, `rbs_room_schedule`, `rbs_list_bookings`.

## Sign-in and what is stored

With `SIT_USERNAME` and `SIT_PASSWORD` in the repository's `.env` (mode 600), sign-in is automatic. The password is typed only into `fs.singaporetech.edu.sg`, once per attempt. A rejected password or an extra verification step blocks further attempts until `node cli/rbs.js unlock`.

Without `.env`, a Chrome window opens and you sign in yourself.

`~/.local/share/sit-rbs/session.json` keeps RBS cookies so most runs skip sign-in. It is ignored and removed on the first run after 24 hours. Neither it nor `.env` is encrypted: anything running as you, including an agent with shell access, can read them. Results returned to an agent go to that agent's model provider.

For a server, see [deploy](../deploy/).

## Result status

- `complete`: every room found was checked
- `partial`: some rooms could not be checked
- `unverified`: nothing could be checked; do not read this as "all booked"
