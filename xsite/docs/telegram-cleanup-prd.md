# PRD: a smaller xSiTe Telegram bot

Status: approved, with the file cache added. Built and deployed on 18 Dec 2026. Kept as a record of the decision; the README describes what it does now.

## Problem

- Too many commands, and most are junk on a phone.
- `/tasks` is not accurate, so it can't be trusted.
- `/files` shows long raw filenames. It is hard to tell what a file is or find the right one.
- The xSiTe forum is unpleasant to read, but it is the main way to keep up while not on campus.

## Principle

Claude does the thinking and the fetching. Telegram is for grabbing things and for being told when something needs you.

## Commands, before and after

| Now | After |
| --- | --- |
| `/tasks` | Removed |
| `/forums` | Removed. Ask Claude |
| `/drafts` | Removed. Replying is for later |
| `/signin`, `/status`, `/refresh` | One command, `/xsite`, with Sign in and Refresh buttons |
| `/files` | Kept and redesigned |
| 8am message with tasks and posts | Silent. A message only if it needs you or the refresh failed |

xSiTe goes from 7 commands to 2. RBS commands are untouched.

## 1. `/files`

Tap through, never type a filename:

```
/files
  ⭐ Saved                important files, put here by Claude
  🕘 Recent               files you or Claude opened lately
  Programming
    Lectures
      Week 1 · Introduction        (PDF)
      Week 2 · Control flow        (PDF)
    Tutorials
    Labs
    Assignments
    Other
```

- Categories and short titles come from the filename. Anything unrecognised goes in Other, so no file is hidden.
- Tapping a file sends it in the chat. If the cache was cleared, it is downloaded again first.

### The cache

A file can be in one of three states. You don't manage any of it.

| | How it gets there | How long it stays |
| --- | --- | --- |
| **Saved** | You tell Claude "keep the stats assignment brief", or Claude judges a file important. New MCP tool `xsite_pin_file` | Until you tell Claude to remove it. The 3-day cleanup never touches it |
| **Recent** | Automatically, whenever Claude reads a file or you open one in Telegram. Newest 15 | Listed until newer files push it out |
| **Everything else** | Downloaded from xSiTe, under its module and category | Cleared after 3 unread days, still listed, downloaded again when tapped |

Robustness:

- A saved file opens even when xSiTe is signed out, down, or the module has closed.
- A cleared file that can't be fetched again says why, instead of failing silently.
- The list of saved and recent files is written atomically, one change at a time.
- A file that no longer exists drops out of Saved and Recent instead of showing a dead button.

## 2. `/xsite`

One message: signed in or not, when xSiTe was last read, and two buttons: **Sign in**, **Refresh**.
The Authenticator code flow and the automatic sign-in messages stay as they are.

## 3. Forums, through Claude

No command and no new screen. You say "what did I miss on the forums?" and get, per module:
announcements that matter, anything from the professor, replies to you, and a one-line summary of the rest.

The MCP tools for this already exist. The work is a "catch me up" section in the study skill, which keeps the date
you last caught up in the study notebook.

## 4. Replies

`/drafts` goes, so the MCP tools `xsite_draft_reply` and `xsite_drafts` are switched off with it. Otherwise Claude could
write drafts that nothing can post. The posting code stays in the core for when you want replies back.

## Changes

- `xsite/telegram/bot.js`, `xsite/telegram/main.js`: commands, file browser, silent daily refresh.
- `xsite/core/`: file categories and titles, pinned files. `xsite/server/service.js` exposes them.
- `xsite/mcp/`: add `xsite_pin_file`, remove the two draft tools.
- `deploy/router/router.js`: the command menu and routing for the shared bot.
- READMEs and tests for the above.
- `study/skill/sit-study/SKILL.md`: the forum catch-up.

One PR, together with the 3-day file cleanup, since Saved files are the exception to it.

## Done when

- The bot's menu shows only `/files` and `/xsite` for xSiTe.
- Any cached file can be opened in 3 taps without typing.
- A file saved by Claude appears under Saved, and survives the 3-day cleanup.
- A normal morning sends nothing. An expired session sends a Sign in button.
- `npm test` passes in `xsite/`, and the router's tests pass.

## Trade-off

The 8am message doubles as proof the server is alive. Once it is silent, a server that is completely down says
nothing. A sign-in problem or a failed refresh still messages you.

## Not in this PRD

- Daily schedule and module prioritisation. That is the next PRD.
- Replying to forum posts.
- Any change to RBS.
