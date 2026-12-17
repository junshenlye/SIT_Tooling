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
| `claude` | hub, RBS MCP, xSiTe MCP | what Claude can do | no SIT password, no way to book or post |
| `telegram` | router, RBS bot, xSiTe bot | what you can do from your phone | the bot token, the booking and posting tokens |
| `core` | RBS server, xSiTe server | signing in to SIT and doing the work | your SIT password and sessions |

One Claude connector carries both systems. No port is opened on your network.

| You want to | Use |
| --- | --- |
| "What do I have to do?", read a lab sheet, get help with it | Claude |
| "Any replies or new posts?", draft a forum reply | Claude |
| **Post** that reply | Telegram: `/drafts`, then two taps |
| Sign in to xSiTe when it asks for a code | Telegram: `/signin` |
| Get a file on your phone | Telegram: `/files` |
| Find a room | Claude or the RBS bot |
| **Book** or cancel a room | the RBS bot |

Booking and xSiTe commands are in the same Telegram bot. Every morning (8:00 Singapore) it reads xSiTe and sends what is due, new forum posts and waiting
drafts. **If that message stops arriving, something is wrong.**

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

Then send `/signin` to the bot, reply with the code, and send `/refresh`.

**Signing in by itself (optional):** add `XSITE_AUTO_SIGNIN=1` to `secrets/sit.env` and restart with `deploy/sit.sh down`,
then `deploy/sit.sh up`. When the xSiTe session expires, `core` tries the password once, and the bot messages you only if
SIT wants a code or something else needs you. Details: [xSiTe's README](../xsite/README.md#signing-in-again-by-itself).

**Moving from `RBS/deploy`:** stop it first with `RBS/deploy/rbs.sh down`. Two copies of one bot clash.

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

It can read, download, and write a reply down as a draft. It **cannot** sign in, post, book or cancel: the
containers it talks to hold no SIT password and no token that allows those. With `XSITE_AUTO_SIGNIN=1`, reading xSiTe
after the session has expired makes `core` try the password once; the model still never sees or chooses it. Text from forums and announcements is
written by other people, so read a draft before you post it.

A reply is sent once. If xSiTe does not say clearly whether it arrived, the draft is marked unsure and is never
sent again: check the forum.

## If it stops working

```bash
deploy/sit.sh status
deploy/sit.sh logs core
```

| What you see | Do this |
| --- | --- |
| A bot says to sign in | `/signin` |
| `LOGIN_BLOCKED` (xSiTe) | fix the cause, then `docker exec <name>-core-1 node /app/xsite/cli/xsite.js unlock` |
| Claude cannot connect | `deploy/sit.sh logs claude cloudflared`; Managed OAuth on, redirect URI exact |
| Claude says a system did not answer | `deploy/sit.sh logs claude core` |

Each system keeps its own sign-in block: after a rejected password, fix `sit.env` before using either.

## Risks you are accepting

- `secrets/sit.env` holds your school password in plain text. Anyone with root or Docker on the machine can read it.
- Cloudflare can see the traffic between Claude and your server, including marks and forum posts.
- Your Cloudflare and Claude accounts are now keys to this. Turn on two-factor sign-in for both.
- Check that SIT's IT rules allow automated sign-in and posting.
