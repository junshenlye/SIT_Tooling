# Running it as one service

```text
Claude app -> Cloudflare (you sign in) -> [cloudflared] -> [claude]   --\
                                                                        > [core] -> xSiTe, RBS
Telegram   <---------------------------------------------- [telegram] --/
```

Four containers, one per responsibility. All but `cloudflared` run from the same image.

| Container | Runs | Responsible for | Holds |
| --- | --- | --- | --- |
| `cloudflared` | the tunnel | the way in from the internet | the tunnel token |
| `claude` | hub, RBS MCP, xSiTe MCP | what Claude can do | no SIT password, no way to post; the booking token |
| `telegram` | router, RBS bot, xSiTe bot | what you can do from your phone | the bot token, the booking token, the xSiTe owner token (sign-in, files) |
| `core` | RBS server, xSiTe server | signing in to SIT and doing the work | your SIT password and sessions |

One Claude connector carries both systems. No port is opened on your network.

| You want to | Use |
| --- | --- |
| "What do I have to do?", read a lab sheet, get help with it | Claude |
| "What did I miss on the forums?" | Claude |
| Watch a Zoom lecture: its link and passcode | Claude |
| Sign in to xSiTe or read it again | Telegram: `/xsite` |
| Get a file on your phone | Telegram: `/files` |
| Find a room | Claude or the RBS bot |
| **Book** or cancel a room | Claude or the RBS bot |

Booking and xSiTe commands are in the same Telegram bot. Every morning (8:00 Singapore) it reads xSiTe, and messages you only if it needs a sign-in or the reading
failed. A server that is completely down therefore says nothing.

## Set up

Needs Docker with Compose. On a Proxmox machine use a VM (Debian 13, 2 cores, 4 GB, 40 GB, start at boot).

```bash
deploy/sit.sh setup
```

Then fill in the files it made in `deploy/secrets/`:

| File | What goes in it |
| --- | --- |
| `sit.env` | your SIT username and password |
| `rbs-bot.env` | one bot token from @BotFather, used for both systems, and your Telegram user ID |
| `tunnel.env`, `access.env` | from Cloudflare, see below |

`tokens.env` and `router.env` are made for you. While the bot token is blank, Telegram is simply not started.

```bash
deploy/sit.sh up
```

Then send `/xsite` to the bot, tap **Sign in**, reply with the code, and tap **Refresh**.

**Signing in by itself (optional):** add `XSITE_AUTO_SIGNIN=1` to `secrets/sit.env` and restart with `deploy/sit.sh down`,
then `deploy/sit.sh up`. When the xSiTe session expires, `core` tries the password once, and the bot messages you only if
SIT wants a code or something else needs you. Details: [xSiTe's README](../xsite/README.md#signing-in-again-by-itself).

## Updating

In a git clone:

```bash
git pull
```

```bash
deploy/sit.sh up
```

`up` rebuilds the image and restarts what changed. A plain restart keeps running the old code.

If the folder on the server was copied there and has no `.git`, copy the new code in first. From a clone on your
laptop, this replaces the code and leaves `deploy/secrets/` and `deploy/data/` alone:

```bash
git archive origin/main RBS xsite deploy ':(exclude)deploy/secrets' | ssh <server> tar -x -C SIT_Tooling
```

## Adding another person

Each person gets their own folder, and so their own four containers, secrets, data, bot and address. Nothing is
shared but the machine and the image.

```bash
git clone https://github.com/junshenlye/SIT_Tooling.git sit-alex
```

```bash
sit-alex/deploy/sit.sh setup alex
```

That names the copy `sit-alex` (containers `sit-alex-core-1` and so on). Then, for that person:

1. A new tunnel, a new address and a new Access application that allows only their email: the steps below.
2. Fill in `sit-alex/deploy/secrets/`: their SIT login, their bot token and Telegram ID, the tunnel token, the AUD
   tag, their email in `OWNER_EMAIL`.
3. `sit-alex/deploy/sit.sh up`.

`sit.sh` refuses to start or stop a name that another folder is already running. A copy with no name is called `sit`.
You own the machine, so you can read their SIT password: tell them before they give it to you.

## Cloudflare and Claude (once per person)

The tunnel sends your address to `http://hub:8080` (a tunnel first made for `door-test` still works). Lock the
address **before** adding the route:

1. **Zero Trust > Access > Applications > Self-hosted**, your address, policy **Allow** with only your email.
2. In the application's advanced settings turn on **Managed OAuth** and allow the redirect URI
   `https://claude.ai/api/mcp/auth_callback`.
3. Put the application's **AUD tag** and your team address in `secrets/access.env`, the tunnel token in
   `secrets/tunnel.env`.
   Put your email in `OWNER_EMAIL` in the same file (required): the hub refuses anyone else, even if the Access
   rule is changed by mistake.
4. In claude.ai: **Settings > Connectors > Add custom connector**, `https://<your address>/mcp`.

Ask Claude to "use the door check tool": it says which systems are answering.

## What a model can and cannot do

It can read, download, put a file under Saved in your `/files`, and **book and cancel rooms and facilities as you**.
It **cannot** sign in or post: the containers it talks to hold no SIT password. With `XSITE_AUTO_SIGNIN=1`, reading
xSiTe after the session has expired makes `core` try the password once; the model still never sees or chooses it.
Text from forums and announcements is written by other people.

## Booking from Claude

`compose.yaml` ships with this **on** (`RBS_MCP_BOOKING: "1"` on `claude`).

**What it exposes.** Whoever controls your signed-in Claude account or Access session can book any room or facility
RBS allows you, and cancel all your upcoming bookings, possibly with penalties. The `claude` container also runs the
hub and the xSiTe MCP under the same user, so all of it can read the booking token. Your SIT password, cookies and
`unlock` stay out of reach.

**Text written by others.** A module page or forum post can try to talk the model into booking or cancelling. The
tool descriptions say only your own words count, but that is an instruction, not a lock: the server cannot know why
a tool was called. In the connector's tool permissions, keep `rbs_book_plan` and `rbs_cancel_bookings` on **ask
every time**. That prompt is the one check a person makes.

What the code does enforce: a plan is prepared first, lasts 15 minutes, works once and holds at most 20 bookings;
each is sent once, stopping at the first unclear outcome; purpose and cancellation reason are fixed texts; a
cancellation must match room, date and time of that booking. RBS's weekly allowance limits booking, not cancelling.

**Cannot be done, and why.**

- All-day study in discussion rooms: RBS allows about 240 minutes a week. Nothing here works round a rule.
- Rooms needing a supporter or purpose category, and labs: website only.
- Booking later, waiting lists, waiting for a cancellation: no scheduler, so nothing changes unattended. It is not
  known that RBS has an opening date at all.
- "Near" across buildings: RBS gives no distances.
- Moving a booking: cancelling and booking again could lose both.
- A Telegram message about what Claude booked: `claude` has no bot token, on purpose.
- Signing RBS in by hand from Claude. `core` signs in by itself when a request needs it.

**Switch it off.** Set `RBS_MCP_BOOKING: "0"` in `compose.yaml`, then `deploy/sit.sh up`. Claude keeps searching; the
Telegram bot keeps booking. An update that replaces or resets `compose.yaml` switches it on again. The token stays
mounted in `claude`; to remove it from there too, delete that service's `volumes` lines. To cut Claude off at once,
remove the connector in claude.ai. A booking being sent when you do any of this may still go through: check your
bookings.

**First release.** Because the file ships with booking on:

1. Set `RBS_MCP_BOOKING: "0"`, run `deploy/sit.sh up`, and check that Claude can read and search.
2. Set the connector's permissions as above, set it to `"1"`, and run `deploy/sit.sh up`.
3. Make the first real booking yourself: one item, more than a day ahead. Cancel it if you like.

**The booking token** is `data/rbs/book-token`, made by `sit.sh` (readable only by you; the containers run as your
user). Start the service with `sit.sh`, not `docker compose`. To replace the token: `deploy/sit.sh down`, delete the
file, `deploy/sit.sh up`. Containers hold on to the old file until they are made again. If `data/rbs/book-token` is
a **folder** (an earlier start without `sit.sh`), run `down`, remove it with `rmdir`, then `up`.

## Deploying another app from Claude (optional)

Off until you turn it on. It lets Claude update **one** other app on this server, one you name here, from anywhere:
pull its branch and rebuild its containers. It cannot run anything else.

| Tool | Does |
| --- | --- |
| `deploy_run` with `dry_run: true` | `git fetch`, then says which commits would come in, whether the folder has changes of its own, and whether the app's compose file is valid. Changes nothing |
| `deploy_run` | `git pull --ff-only`, then `docker compose up -d --build --remove-orphans` for that app. Returns at once; one run at a time |
| `deploy_status` | how the last run went, the app's containers, and its last 30 log lines |

**Turn it on.**

1. Clone the app on the server, owned by the same user that runs `sit.sh`, with its compose file at the top, for
   example in `/srv/apps/myapp`. For a private repository, make a read-only deploy key just for it and put the private
   half in `deploy/data/deployer/deploy-key` (GitHub: the repository's **Settings > Deploy keys**, write access off),
   and clone with the `git@github.com:` address.
2. Fill in `DEPLOY_DIR` (and if you like `DEPLOY_PROJECT`, `DEPLOY_LABEL`) in `secrets/deploy.env`, which `sit.sh`
   made. `DEPLOY_TOKEN` is already there.
3. `deploy/sit.sh up`. It builds the small `sit-deployer` image and starts the `deployer` container.
4. In the connector's tool permissions, set `deploy_run` to **ask every time**.
5. Ask Claude for a dry run first.

**What it exposes.** The `deployer` container holds the Docker socket, which is the same as root on this machine.
That is why it is its own container with its own image: it takes requests only from the hub, with `DEPLOY_TOKEN`; the
folder, project name, branch and commands are fixed in `secrets/deploy.env` and the code, and no request can change
them. Whoever controls your Claude account can deploy whatever is on that app's branch, so whoever can push to that
repository can run code on this server through it, as they already could when you pulled by hand. The first
connection to GitHub trusts its host key and keeps it in `data/deployer/known_hosts`; to check it instead, put
GitHub's published keys there before the first run.

**Switch it off.** Empty `DEPLOY_DIR`, then `deploy/sit.sh down` and `deploy/sit.sh up` (a plain `up` leaves the old
`deployer` container running). To cut Claude off at once, remove the connector in claude.ai.

## If it stops working

```bash
deploy/sit.sh status
deploy/sit.sh logs core
```

| What you see | Do this |
| --- | --- |
| A bot says to sign in | `/xsite`, or `/book` for rooms |
| `LOGIN_BLOCKED` (xSiTe) | fix the cause, then `docker exec <name>-core-1 node /app/xsite/cli/xsite.js unlock` |
| `LOGIN_BLOCKED` (rooms) | fix the cause, then `docker exec <name>-core-1 node /app/RBS/cli/rbs.js unlock` |
| Claude cannot connect | `deploy/sit.sh logs claude cloudflared`; Managed OAuth on, redirect URI exact |
| Claude says a system did not answer | `deploy/sit.sh logs claude core` |

Each system keeps its own sign-in block: after a rejected password, fix `sit.env` before using either.

## Risks you are accepting

- `secrets/sit.env` holds your school password in plain text. Anyone with root or Docker on the machine can read it.
- Cloudflare can see the traffic between Claude and your server, including marks and forum posts.
- Your Cloudflare and Claude accounts are now keys to this, including booking and cancelling in your name. Turn on
  two-factor sign-in for both.
- Check that SIT's IT rules allow automated sign-in and booking.
