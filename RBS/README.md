# RBS

SIT Resource Booking System, discussion rooms. **The Telegram bot and the laptop agent can book and cancel. The command line only reads.**

    core/     sign-in, RBS reads, and the booking and cancelling steps. Only the server imports the browser parts.
    server/   the one process that touches RBS: HTTP API, token, single queue
    client/   how every interface calls the server
    cli/      deterministic command line
    mcp/      MCP server for agents on your laptop
    telegram/ button-only bot for the phone
    scripts/  live check
    test/     unit tests, plus end-to-end tests against a fake SIT
    docs/     user flows and architecture
    deploy/   Docker setup for a homelab

## Run

Needs Node.js 22+ and Google Chrome. In this folder, copy `.env.example` to `.env`, fill it in, `chmod 600 .env`.
For the bot, do the same with `telegram.env.example` and `telegram.env`.

    cd RBS
    npm install
    npm start                # terminal 1: the server, on 127.0.0.1:8787

    node cli/rbs.js login    # terminal 2
    node cli/rbs.js find <date> <from> <to> [--duration 60] [--capacity 6] [--building E2]
    node cli/rbs.js room <code> <date> <from> <to>
    node cli/rbs.js bookings [upcoming|pending|past]
    node cli/rbs.js plan plan.json
    node cli/rbs.js status | logout | unlock

For a homelab, see [deploy](deploy/).

## Check it against real RBS

With the server running and `.env` filled in:

    npm run verify

`verify` only reads. Compare the rooms and booking count it prints with the website. User flows: [docs/FLOWS.md](docs/FLOWS.md). Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Clients on another machine

A client needs only the server address and token, never the SIT password. Put them in `~/.config/sit-rbs/client.env` (mode 600):

    RBS_URL=http://127.0.0.1:8787
    RBS_TOKEN=...

Reach a remote server through an SSH tunnel (`ssh -N -L 8787:127.0.0.1:8787 homelab`). Plain `http` to any other host is refused unless `RBS_ALLOW_HTTP=1`.

## Laptop agent

For booking in bulk or to a pattern ("every Tue and Thu 2-4pm until exams"). With the server running:

    claude mcp add sit-rbs -- node /absolute/path/to/RBS/mcp/server.js

Other clients: see [mcp/examples](mcp/examples/). The agent prepares a list, you say yes, it books.
Leave `rbs_book_plan` and `rbs_cancel_bookings` on "ask every time": that prompt is your last check.

Booking and cancelling also need the second token. On the server's own machine it is found by itself.
Elsewhere, add `RBS_BOOK_TOKEN=...` (the contents of `book-token` in the server's data folder) to `client.env`.

## Behaviour

- One RBS request runs at a time. Up to 10 wait; more get `BUSY`.
- A job running over 150 seconds is stopped (`TIMEOUT`).
- Identical searches share one visit and are reused for 30 seconds. `checked_at` shows the age.
- `complete`: every room found was checked. `partial`: some were not. `unverified`: nothing could be checked, so do not read it as "all booked".

## Sign-in and what is stored

The server types the password only into `fs.singaporetech.edu.sg`, once per attempt. A rejected password or an extra verification step blocks further attempts until `unlock`, run on the server.

`session.json` (in `~/.local/share/sit-rbs/`, or `deploy/data/`) keeps RBS cookies so most requests skip sign-in. Neither it nor `.env` is encrypted: anything running as that user can read them. The token gives full access to your bookings view, and with the booking token it can book and cancel, so treat both like passwords. Results returned to an agent go to that agent's model provider.
