# SIT Tooling

Self-hosted tools that cut the clicking out of everyday systems at the Singapore Institute of Technology.

![Node.js 22+](https://img.shields.io/badge/node-22%2B-339933) ![Self-hosted](https://img.shields.io/badge/hosting-self--hosted-555) ![Unofficial](https://img.shields.io/badge/status-unofficial-orange)

> **Unofficial.** Not affiliated with or endorsed by SIT. These tools sign in with your own account and drive the
> real websites. Check that SIT's IT and booking rules allow that before you use them. Use at your own risk.

## Systems

| Folder | System | What you get | State |
| --- | --- | --- | --- |
| [**RBS**](RBS/) | Resource Booking System, discussion rooms | Find, book and cancel from Telegram or an AI agent | In daily use on a laptop |
| [**xsite**](xsite/) | xSiTe, the learning site | Tasks, grades, files and forums from Claude or Telegram; replies drafted by a model, posted by you | New |
| [IN4SIT](IN4SIT/) | IN4SIT | | Not started |

**Start here: [RBS/README.md](RBS/README.md) or [xsite/README.md](xsite/README.md)**

## Principles

- **One user, your own credentials.** Do not hold other people's passwords.
- **Secrets stay on your machine.** Settings files are git-ignored; only `*.example` templates are committed.
- **Gentle on the real systems.** One request at a time, and nothing runs unless you ask.
- **Honest answers.** An unclear result is reported as unclear, never as success.
- **Nothing changes without your yes.** Booking, cancelling and posting a forum reply each take an explicit confirmation.

## How it fits together

```mermaid
flowchart TB
    claude([Claude app]) --> cf[Cloudflare sign-in and tunnel]
    cf --> hub["deploy/hub<br/>one connector, checks the signature"]
    phone([Telegram app]) <--> tg[Telegram]

    subgraph xsite ["xsite/"]
        xmcp["mcp/<br/>read and draft"] --> xclient["client/"]
        xbot["telegram/<br/>sign in, post, files"] --> xclient
        xclient -- HTTP --> xserver["server/<br/>one browser, one queue"]
        xserver --> xcore["core/<br/>sign-in, snapshot, forums, files, drafts"]
        xcli["cli/"] --> xcore
        xmcp -. on a laptop .-> xserver
    end

    subgraph rbs ["RBS/"]
        rmcp["mcp/<br/>search only when remote"] --> rclient["client/"]
        rbot["telegram/<br/>search, book, cancel"] --> rclient
        rcli["cli/"] --> rclient
        rcli -. sign-in only .-> rcore
        rclient -- HTTP --> rserver["server/<br/>one queue"]
        rserver --> rcore["core/<br/>sign-in, search, booking"]
    end

    hub --> xmcp
    hub --> rmcp
    tg <--> xbot
    tg <--> rbot
    xcore --> sitx[(xSiTe)]
    rcore --> sitr[(RBS)]
```

The two systems never import from each other. `deploy/` only runs them side by side; each folder's `shared/` or
`core/config.js` is its own.

## Repository layout

One folder per system, and it owns everything for that system: code, tests, docs, settings files and deployment.
Systems do not import from each other. Only repository-wide rules and the shared server setup in [deploy/](deploy/)
live at the root.

    RBS/        discussion room booking
    xsite/      xSiTe tasks, files, forums and replies
    IN4SIT/     not started
    deploy/     runs the systems together as one service (see deploy/README.md)
    AGENTS.md   rules for AI agents (and people) changing this repository

## Contributing

This is a personal project. If you fork it, read [AGENTS.md](AGENTS.md) first, and never test against the real SIT
systems from automated tests.

No licence has been chosen yet, so all rights are reserved by the author.
