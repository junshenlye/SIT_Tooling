# Homelab

Needs Docker with Compose. Run from the repository root on the server.

    cp .env.example .env && chmod 600 .env    # then edit it on the server
    deploy/rbs.sh build
    deploy/rbs.sh login
    deploy/rbs.sh find <date> <from> <to> --capacity 4

Nothing listens on the network. Reach it from your other devices over SSH:

    ssh homelab /path/to/SIT_Tooling/deploy/rbs.sh find <date> <from> <to>

Use a private network such as Tailscale when away from home; do not forward ports.

## If it stops working

| Message | Do this |
| --- | --- |
| `LOGIN_BLOCKED` | Read the reason, fix it, then `deploy/rbs.sh unlock`. Do not unlock repeatedly. |
| `UNEXPECTED_RESPONSE`, `UNVERIFIED` | RBS probably changed. Use the website until fixed. |
| `PORTAL_UNAVAILABLE` | RBS or your connection is down. Try later. |
| `BROWSER_FAILED` | Rebuild. The image and `playwright-core` versions must match. |

After changing your SIT password, update `.env`.

## Risks you are accepting

- `.env` holds your school password in plain text. Root on the server, anyone who can use Docker there, and backups of this folder can read it.
- The browser in the container runs without Chrome's sandbox. It only visits SIT.
- Check that SIT's IT rules allow automated sign-in.
