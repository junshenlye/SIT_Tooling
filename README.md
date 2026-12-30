# SIT Tooling

Self-hosted tools that cut the clicking out of everyday systems at the Singapore Institute of Technology.

![Node.js 22+](https://img.shields.io/badge/node-22%2B-339933) ![Self-hosted](https://img.shields.io/badge/hosting-self--hosted-555) ![Unofficial](https://img.shields.io/badge/status-unofficial-orange)

> **Unofficial.** Not affiliated with or endorsed by SIT. These tools sign in with your own account and drive the
> real websites. Check that SIT's IT and booking rules allow that before you use them. Use at your own risk.

## Systems

| Folder | System | What you get | State |
| --- | --- | --- | --- |
| [**RBS**](RBS/) | Resource Booking System, discussion rooms | Find, book and cancel rooms and sports facilities from Telegram or an AI agent | In use on a home server |
| [**xsite**](xsite/) | xSiTe, the learning site | Ask Claude about lectures, grades and forums; open lecture files from Telegram | In use on a home server |
| [IN4SIT](IN4SIT/) | IN4SIT | | Not started |

**Start here: [RBS/README.md](RBS/README.md) or [xsite/README.md](xsite/README.md)**

## Principles

- **One user, your own credentials.** Do not hold other people's passwords.
- **Secrets stay on your machine.** Settings files are git-ignored; only `*.example` templates are committed.
- **Gentle on the real systems.** One request at a time. The only thing that runs unasked is one reading of xSiTe each morning.
- **Honest answers.** An unclear result is reported as unclear, never as success.
- **Nothing changes unless you ask.** Booking and cancelling need your tap, or a request to Claude that names them. xSiTe is only read.

## What you can do

| You want to | Do this |
| --- | --- |
| Know what you missed | Ask Claude: *"what did I miss on the forums?"* |
| Understand a lecture or lab sheet | Ask Claude: *"explain the week 3 slides"* |
| Keep a file handy on your phone | Ask Claude: *"keep the assignment brief"* |
| Open a lecture file | Telegram: `/files`, then tap module, category, file |
| Sign in to xSiTe or read it again | Telegram: `/xsite` |
| Book a room or court | Telegram: `/book` |

How a file gets to your phone:

```mermaid
flowchart LR
    sit[(xSiTe)] -->|download| cache["Files on your server<br/>one folder per module"]
    claude([Claude]) -->|reads| cache
    claude -->|"'keep this'"| saved["Saved<br/>never cleared"]
    cache --> saved
    cache -->|"you or Claude open it"| recent["Recent<br/>last 15"]
    cache -->|"unread for 3 days"| gone["Cleared<br/>downloaded again when tapped"]
    saved --> files["Telegram /files"]
    recent --> files
    cache -->|"sorted by file name"| files
    files --> phone([Your phone])
```

## How it fits together

```mermaid
flowchart TB
    claude([Claude app]) --> cf[Cloudflare sign-in and tunnel]
    cf --> hub["deploy/hub<br/>one connector, checks the signature"]
    phone([Telegram app]) <--> tg[Telegram]

    subgraph xsite ["xsite/"]
        xmcp["mcp/<br/>read, save files for you"] --> xclient["client/"]
        xbot["telegram/<br/>/files, /xsite"] --> xclient
        xclient -- HTTP --> xserver["server/<br/>one browser, one queue"]
        xserver --> xcore["core/<br/>sign-in, snapshot, forums, files, file cache"]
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

    RBS/        room and facility booking
    xsite/      xSiTe lectures, files, grades and forums
    IN4SIT/     not started
    deploy/     runs the systems together as one service (see deploy/README.md)
    AGENTS.md   rules for AI agents (and people) changing this repository

## Contributing

This is a personal project. If you fork it, read [AGENTS.md](AGENTS.md) first, and never test against the real SIT
systems from automated tests. Every pull request runs all the tests. A nightly agent, once switched on, works from
[.github/FACTORY.md](.github/FACTORY.md) and opens pull requests for a person to merge.

No licence has been chosen yet, so all rights are reserved by the author.
