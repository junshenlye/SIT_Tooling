# RBS: room and facility booking

Check, book and cancel SIT discussion rooms, library rooms, sports facilities and the dance studio without clicking
through the Resource Booking System.

- **On your phone:** a button-only Telegram bot. No typing, no AI.
- **On your laptop:** an MCP server, so an AI agent can handle patterns such as "every Thursday until exams".
- **In the Claude app, anywhere:** the same tools as a connector, when run with [deploy](../deploy/README.md).
- **In your terminal:** a read-only command line.

All three talk to one small server you run yourself, which is the only thing that touches RBS.

> **Unofficial**, and for your own account only. Check SIT's IT and booking rules before using it.

## What it can do

| | Telegram | Agent (MCP) | Command line |
| --- | :---: | :---: | :---: |
| Find free rooms | ✅ picture per building | ✅ | ✅ |
| Remaining allowance | ✅ | ✅ | |
| Your bookings | ✅ | ✅ | ✅ |
| Book | ✅ one block at a time | ✅ up to 20 at once | |
| Cancel | ✅ | ✅ up to 20 at once | |

Safeguards:

- Booking and cancelling are each sent **once** and never retried. Success is shown only when your booking list
  agrees; otherwise you are told to check RBS.
- A choice that would strand a lone free half hour is refused.
- A rejected password blocks further sign-ins until you unlock it. So does what looks like an extra verification step,
  unless RBS is later seen to be signed in.

## How it fits together

```mermaid
flowchart LR
  TG[Telegram bot] --> API
  MCP[MCP server] --> API
  CLI[Command line] --> API
  API["Server: token + single queue"] --> B[Headless browser] --> RBS[(SIT RBS)]
  ENV[".env on the server"] -.-> B
```

More: [user flows](docs/FLOWS.md), [architecture](docs/ARCHITECTURE.md).

## Quick start

You need Node.js 22+, Google Chrome and an SIT account that signs in with a password.

```bash
git clone https://github.com/junshenlye/SIT_Tooling.git
cd SIT_Tooling/RBS
npm install
cp .env.example .env && chmod 600 .env
```

Edit `.env`: your SIT username and password, and an `RBS_TOKEN` made with `openssl rand -hex 32`. Then:

```bash
npm start
```

In a second terminal, from the same folder:

```bash
node cli/rbs.js login
```

```bash
npm run verify
```

`verify` only reads. Compare the rooms and booking count it prints with the website.

## Telegram bot

1. Create a bot with [@BotFather](https://t.me/BotFather) and note its token.
2. Find your numeric Telegram user ID.
3. `cp telegram.env.example telegram.env && chmod 600 telegram.env`, then fill it in.
4. With the server running, `npm run telegram`, then send your bot `/start` in a private chat.

The bot answers only your user ID. Anyone who takes over your Telegram account could book and cancel in your name,
and Telegram stores what the bot sends.

## AI agent (MCP)

With the server running:

```bash
claude mcp add sit-rbs -- node /absolute/path/to/SIT_Tooling/RBS/mcp/server.js
```

Other clients: see [mcp/examples](mcp/examples/). Then ask in plain words, for example
*"Book an E2 level 4 room every Thursday in March, 2 to 3pm, for 4 people."* The agent prepares a list and books
exactly that list. It asks you first only when the list goes beyond what you asked, or the dates came from
something you did not write, such as a module page or an e-mail.

| Tool | Does | Changes RBS |
| --- | --- | :---: |
| `rbs_status`, `rbs_login` | Check or start the server's sign-in | no |
| `rbs_find_rooms`, `rbs_find_many`, `rbs_room_schedule` | Search, optionally `near` a building or room | no |
| `rbs_limits` | Allowance left, buildings and, for kinds needing notice, the first day, for a date | no |
| `rbs_snapshot` | Free time over up to 31 days in one to three buildings | no |
| `rbs_list_bookings` | Your bookings | no |
| `rbs_prepare_bookings` | Ask RBS what is allowed; repeats weekly, picks rooms if you give none | no |
| `rbs_book_plan` | Book a prepared list | **yes** |
| `rbs_cancel_bookings` | Cancel listed bookings, after stopping a booking still running | **yes** |
| `rbs_wait` | Wait for a job that reported `running` | no |

Leave `rbs_book_plan` and `rbs_cancel_bookings` on "ask every time" in your agent app. When to ask is otherwise
only an instruction to the model, which text it reads can fool; that prompt is the one check a person makes. What
the tools return goes to your agent's model provider.

Preparing, booking, cancelling and `rbs_find_many` can take longer than one call: after 45 seconds they answer
`running` with a `job_id`, and `rbs_wait` fetches the result (kept 60 minutes, lost if the MCP server restarts).

Through the remote connector there is no `rbs_login`, the purpose is one of the fixed texts for that kind, and the
cancellation reason is always "Plans changed". [deploy](../deploy/README.md#booking-from-claude) says what this
exposes and how to switch it off.

## Command line

    node cli/rbs.js find <date> <from> <to> [--duration 60] [--capacity 6] [--building E2]
    node cli/rbs.js room <code> <date> <from> <to>
    node cli/rbs.js bookings [upcoming|pending|past]
    node cli/rbs.js plan plan.json
    node cli/rbs.js status | logout | unlock

## Clients on another machine

A client needs only the server address and token, never the SIT password. Put them in
`~/.config/sit-rbs/client.env` (mode 600):

    RBS_URL=http://127.0.0.1:8787
    RBS_TOKEN=...

Reach a remote server through an SSH tunnel (`ssh -N -L 8787:127.0.0.1:8787 homelab`). Plain `http` to any other
host is refused unless `RBS_ALLOW_HTTP=1`.

Booking and cancelling also need a second token. On the server's own machine it is found by itself. Elsewhere, add
`RBS_BOOK_TOKEN=...` (the contents of `book-token` in the server's data folder) to `client.env`.

## Behaviour

- One RBS request runs at a time. Up to 10 wait; more get `BUSY`.
- A job running over 150 seconds is stopped (`TIMEOUT`).
- Identical searches share one visit and are reused for 30 seconds. `checked_at` shows the age.
- Reads within 2 minutes of each other reuse the loaded booking page. Room data is still asked of RBS each time.
- `complete`: every room found was checked. `partial`: some were not. `unverified`: nothing could be checked, so do
  not read it as "all booked".

## Sign-in and what is stored

The server types the password only into `fs.singaporetech.edu.sg`, once per attempt. A rejected password or an
extra verification step blocks further attempts until `unlock`, run on the server. `logout` does not lift the block.

A very slow sign-in can look like an extra step. If a later request finds RBS signed in without the password, that
block is lifted, and so is the 15-minute pause after an unfinished attempt. A block for a rejected password, or a block
file that cannot be read, stays until `unlock`.

`session.json` (in `~/.local/share/sit-rbs/`, or `../deploy/data/rbs/` on the server) keeps RBS cookies so most requests skip sign-in.
Neither it nor `.env` is encrypted: anything running as that user can read them. Treat both tokens like passwords.

## Known limits

- The weekly allowance (240 minutes seen for discussion rooms) is counted Monday to Sunday here; RBS has the last
  word. All-day study in discussion rooms is not possible.
- How far ahead RBS takes bookings is unknown. There is no waiting list or scheduler.
- Late cancellations can carry a penalty. The cutoff is unknown.
- RBS mentions a maximum of 5 bookings; what it counts is unknown.
- Rooms needing a supporter or a purpose category must be booked on the website.
- If RBS changes its pages, parts of this will stop working.
- To run it on a server, use [../deploy](../deploy/README.md), which runs it together with xSiTe.

## Development

    core/     sign-in, RBS reads, and the booking and cancelling steps. Only the server imports it (and `rbs unlock`).
    server/   the one process that touches RBS: HTTP API, token, single queue
    client/   how every interface calls the server
    shared/   what several layers use: settings, errors, dates, the booking habit rules, tokens
    cli/      deterministic command line
    mcp/      MCP server for agents
    telegram/ button-only bot
    scripts/  live check
    test/     unit tests, plus end-to-end tests against a fake SIT
    docs/     user flows and architecture

To see where a request spends its time, start the server with `RBS_TIMING=1 npm start`.

`npm test` runs everything against a fake SIT; it needs Google Chrome. See [AGENTS.md](AGENTS.md) before changing
anything that books or cancels.
