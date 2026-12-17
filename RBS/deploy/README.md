# Homelab

> This is the older setup for RBS on its own. To run RBS and xSiTe together, which is what is in use, see
> [../../deploy/README.md](../../deploy/README.md). Do not run both: two copies of one bot clash.

Needs Docker with Compose. Run from the `RBS` folder on the server.

    cp .env.example .env && chmod 600 .env    # then edit it on the server
    deploy/rbs.sh up
    deploy/rbs.sh login
    deploy/rbs.sh find <date> <from> <to> --capacity 4

## Telegram

1. Create a bot with @BotFather and note its token.
2. Find your numeric user ID.
3. `cp telegram.env.example telegram.env && chmod 600 telegram.env`, then fill it in.
4. `deploy/rbs.sh up`, then send the bot `/start`.

The bot can **book and cancel**. Anyone who takes over your Telegram account could do both in your name.

Room results and your upcoming bookings pass through Telegram, which stores bot chats. Anyone who takes over your Telegram account can see them.

The API listens on the server's `127.0.0.1:8787` only. From your laptop:

    ssh -N -L 8787:127.0.0.1:8787 homelab

For the laptop agent to book or cancel against this server, copy the contents of `deploy/data/book-token` into
`RBS_BOOK_TOKEN` in the laptop's `~/.config/sit-rbs/client.env`.

Do not forward the port on your router.

## If it stops working

| Message | Do this |
| --- | --- |
| `LOGIN_BLOCKED` | Read the reason, fix it, then `deploy/rbs.sh unlock`. Do not unlock repeatedly. |
| `UNEXPECTED_RESPONSE`, `UNVERIFIED` | RBS probably changed. Use the website until fixed. |
| `PORTAL_UNAVAILABLE`, `TIMEOUT` | RBS or your connection is down or slow. Try later. |
| `BROWSER_FAILED` | `deploy/rbs.sh up` to rebuild. The image and `playwright-core` versions must match. |
| `SERVER_UNREACHABLE` | `deploy/rbs.sh logs`. |

After changing your SIT password, update `.env`.

## Risks you are accepting

- `.env` holds your school password in plain text. Root on the server, anyone who can use Docker there, and backups of this folder can read it.
- The browser in the container runs without Chrome's sandbox. It only visits SIT.
- Check that SIT's IT rules allow automated sign-in.
