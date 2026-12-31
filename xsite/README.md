# xSiTe

Lecture files, grades, deadlines, announcements and forums from xSiTe: ask a model about them, and open the files
from Telegram. It only reads xSiTe.

| Folder | What it does |
| --- | --- |
| `core/` | sign-in, reading xSiTe, the snapshot, file text, the file cache |
| `server/` | owns the browser and the saved session; everything goes through `service.js` |
| `client/` | how the other layers reach the server |
| `mcp/` | tools for a model: read, fetch Zoom transcripts, and put files under Saved; never sign in or post |
| `telegram/` | your controls: `/files` and `/xsite`, the sign-in code, the daily reading |
| `cli/` | the same reading from a terminal |

[`deploy/`](../deploy/README.md) runs it as a service with a Claude connector. The rest of this page runs it on
its own.

## From your phone

```text
/files                                /xsite
 ├─ ⭐ Saved    kept by Claude         Checking xSiTe…
 ├─ 🕘 Recent   last 15 opened          └─ Signed in. Last read: today 08:00
 └─ Programming Fundamentals               [ Sign in ]  [ Refresh ]
     ├─ Lectures
     │   ├─ Week 1 Introduction · PDF   <- tap, and the file lands in the chat
     │   └─ Week 2 Control Flow · PDF
     ├─ Tutorials
     ├─ Labs
     ├─ Assignments
     └─ Other
```

Or type what you want, such as `week 5 lab` or `1103 project brief`, and tap the file. Each answer says which module and
folder it is in, and many answers are split by module first.

It looks in the newest trimester first. To narrow it further, pick favourites under `/files` > Choose favourites: a tap on
the heart adds or removes a module. Everything else stays under Other modules.

`/clear` empties the chat, the booking bot's messages included. Files stay on the server. Telegram does not let a bot
delete messages over two days old.

Every morning it reads xSiTe by itself, saves new files and checks itself. It messages you only if it needs a sign-in,
the reading failed or something newly stopped working, and on Mondays to say that it works.

### Zoom lecture recordings

Each refresh looks at the Zoom page of every current module and saves the transcripts that are new, up to three per
module. Then ask Claude *"what should I focus on in Monday's networks lecture?"* and the notes name the minute.

Tried against the real Zoom pages for listing, the passcode and the player. Every recording tried had downloading switched
off, so saving a transcript from Zoom has only been tried with made-up pages.

- It only uses Zoom's own **Download** button. Where the host switched it off there is no transcript, and you get the link.
  It asks again after a week.
- The passcode is copied from the Zoom page, given to Zoom's player (twice if it did not open) and never saved or
  logged. A link is saved without it, so Zoom may ask for it: ask Claude for the passcode, which is read from Zoom then
  and shown to you with the link. It is then part of that conversation, so don't share a chat that holds one.
- Speakers' names are taken off a transcript as below, and a meeting's topic is cut to its week, kind and numbers.
- The server never saves video. To keep one on your own computer, sign in there, then run:

      node cli/xsite.js snapshot
      node cli/xsite.js recordings INF1001               # list them, and save new transcripts
      node cli/xsite.js recordings INF1001 --video <id>  # also that video, if Zoom offers it

- Only the "Cloud Recordings" list is read, up to ten pages, and of a recording in several parts only the first.
- On with `XSITE_ZOOM=1` (set in [`deploy/compose.yaml`](../deploy/compose.yaml)); `"0"` switches it off.
- A transcript holds other people's words. What Claude reads of it is sent to Claude. Use it for your own study.

### Experiment: sending your own transcripts

Off by default. It has only been tried with made-up transcripts, not with a real one from Zoom or Teams. To switch it on, set
`XSITE_TRANSCRIPTS` to `"1"` in [`deploy/compose.yaml`](../deploy/compose.yaml) and run `deploy/sit.sh up`. Without `deploy/`,
start the server with `XSITE_TRANSCRIPTS=1`. Switched off again, it takes no new ones; those already sent stay readable until
you remove them.

Send the bot a transcript file (`.vtt`, `.srt` or `.txt`, up to 5 MB) with a caption such as `1103 week 5 lecture`. It is
saved in that module as `Week 5 Lecture transcript.vtt`, and the answer has an **Undo** button. Without a caption, or when the
module is not clear, it asks. Then ask Claude *"what did the lecturer say about heaps in week 5?"* and the answer can name
the minute: `pages: "70-75"` means minutes 70 to 75.

- Speakers' names are taken off. Whoever speaks most is unmarked, everyone else is `[other speaker]`. If the file does not
  say who speaks, nobody can be marked, so any of it may be a student's. A name that is spoken aloud stays. The file itself
  keeps its names, and only you can get it, in Telegram.
- Files from Zoom and Teams say clearly who speaks. In one typed by hand a name can look like a subject (`Python: ...`), so
  a single first name that is there only once may stay, and a few words before a colon may go.
- **Undo** works until the bot restarts. After that, send the same file again and tap **Remove** (while it is switched on).
- Captions mishear words. Check what matters against the slides. Plain text has no minutes.
- **A transcript holds other people's words, students included.** It stays on your server, and what Claude reads of it is sent
  to Claude. Send only recordings you may use. xSiTe does not have the file, so the cleanup never deletes it.

## How you know it works

Each refresh ends with a checkup, shown in `/xsite` and by the tool `xsite_health`:

- every list could be read, and nothing collapsed: titles, dates, texts, forum posts and files are counted each time,
  because xSiTe can change without giving an error. What suddenly disappears is kept for a week before it is believed
- every file was saved and its text could be taken out
- words taken from each module's files are found again by search
- finding files still works: it is tried with searches made from every file that is there, so the test grows with your
  modules, and with your own searches. Tapping an answer makes that search a test. If fewer work than before, or one of
  yours stops working, it says so. Your searches stay in `snapshot/.searches.json`, and the last ones that found nothing
  are shown in `/xsite`

A new problem is sent to Telegram once, whoever asked for the refresh, and stays in `/xsite` until it is solved. Answers made from a reading older than
36 hours start with a note that says so. **No Monday message means that the server itself is down.**

One job uses xSiTe at a time. One that takes over 4 minutes (30 for a refresh, a whole module or a sign-in) is stopped and
reported as `TIMEOUT`, not repeated. While a refresh runs, anything else that must read xSiTe is told `BUSY` at once.

What it cannot read: video pictures and sound, and interactive lessons, because opening one marks it as viewed. Search gives their address.

## Sign in

You need Node.js 22+, Google Chrome and your SIT account.

    cd xsite
    npm install
    cp .env.example .env && chmod 600 .env   # then put your username and password in it
    node cli/xsite.js login

If SIT asks for a code after the password, type it when prompted; it does not always. If sign-in stops at a step the tool does
not know, `login --show` opens a browser window where you finish it yourself.

### Signing in again by itself

Off by default, and only for the server (`npm run server`, or `core` in [`deploy/`](../deploy/README.md)). To turn it on,
put `XSITE_AUTO_SIGNIN=1` in the file that holds your password: `.env`, or `deploy/secrets/sit.env` for the service.

It signs in only when a task needs xSiTe: the daily reading, or a refresh, a download, a missing file or a forum reading
that you or Claude asked for. The daily reading is also made up when the bot starts and the last good one is over a day
old, and reading such old lists (overview, search, exam hints, a module, forum activity) starts one in the background,
at most once an hour. Nothing watches the session or keeps it alive, and checking the status only looks. Search and
reading answer from what is already saved. When such a task finds that the saved session has expired:

- The server tries your username and password once. If that is enough, the operation carries on.
- If SIT wants a code, the server stops there and your bot sends you one message with a **Sign in** button. Tap it
  and reply with the code, as with `/xsite`. Until you do, callers are told it is waiting for your code on Telegram.
- If the password is rejected, or sign-in stops at any other step, you get one message and nothing more is tried.

There is at most one attempt for each expired session and at most one every 30 minutes, however many times a model
asks. If SIT could not be reached at all, so no password was typed, it may try again after 15 minutes. Nothing signs in
by itself after `logout`. What it has already tried is kept in `auto-signin.json`
beside the session.

## Modules

    node cli/xsite.js modules           # current modules
    node cli/xsite.js modules --all     # including past and closed ones
    node cli/xsite.js modules --json    # plain data, for a model to reformat

"Current" means open to you and inside its start and end dates, if it has any. The list comes from xSiTe's
data interface and is all pages or an error.

## Snapshot

    node cli/xsite.js snapshot

Only the lists; the server's refresh also saves files and forums and runs the checkup. Writes `snapshot/` (ignored by git): `overview.md` with what is coming up, what changed and what could not be
read, unread forum counts, and per current module a `summary.md` and a `data.json` for a model. It holds grades, assignments and
your submissions, quizzes, due items, announcements and the list of content. No files are downloaded and no
forum posts are read; see Forums for that. These are your marks: sharing a summary with a model sends it to that model.

## Forums

    node cli/xsite.js forums INF1001                 # read a module's forums, list its threads
    node cli/xsite.js forums INF1001 --thread 1234   # one thread with its replies, from that reading

Threads with posts that are new since your last reading come first; "unread" is xSiTe's own count, which
reading here does not change. The module's folder gets `forums.md` with every post. Posts carry your
classmates' names, so sharing them with a model sends those names to it. The snapshot's overview shows unread
counts per module without reading any posts.

## Download files

    node cli/xsite.js download networks   # modules whose name or code contains "networks"
    node cli/xsite.js download            # every current module

Zoom recordings are not content files: see [Zoom lecture recordings](#zoom-lecture-recordings).

Saves content files into each module's `snapshot/<module>/files/`: documents, slides, web pages and code, not
video or audio, nothing over 100 MB, and not links, SCORM lessons or `ContentService` items. Files already saved
are skipped. A changed file is saved as a new copy, so your own notes are never overwritten. These files come
from other people: open them as you would any download.

### Clearing old files

Set `XSITE_KEEP_DAYS=3` on the server process (the service in [`deploy/`](../deploy/README.md) does) and downloaded files
that have not been read for three days are deleted after the next refresh. They stay listed, and reading one fetches it
again. Only modules that are still open on xSiTe are cleared, but **a file cleared before its module closes cannot be
fetched afterwards**. Leave it unset to keep everything.

### Saved and recent files

In Telegram, `/files` lists your modules, each split into lectures, tutorials, labs, assignments and other, going by
the file names. Above them are **Saved**, files a model put there with `xsite_pin_file` ("keep the assignment brief"),
and **Recent**, the last 15 files you or a model opened. Saved files are never cleared. Both lists are in
`snapshot/.shelf.json`.

## Use it from a model (MCP)

    claude mcp add sit-xsite -- node /absolute/path/to/SIT_Tooling/xsite/mcp/server.js

Then ask in plain words: *"What did I miss on the forums?"*, *"Get the INF1001 lab files and summarise the latest one."*

| Tool | Does | Contacts xSiTe |
| --- | --- | :---: |
| `xsite_search` | Find words in everything already read; names the page, slide or post | no |
| `xsite_exam_hints` | Sentences about what is tested, the format, marks and hints, with sources | no |
| `xsite_overview` | Reads the last snapshot | no |
| `xsite_module` | One module in brief, or one of its lists in full with `part` | no |
| `xsite_health` | The last checkup: what works, and what does not | no |
| `xsite_read_file` | The text of a file, some `pages`, or an `outline` of them | only if the file is not here |
| `xsite_forum_activity` | Replies and new posts, from the last reading | no |
| `xsite_refresh` | Read everything again, save new files, run the checkup | yes |
| `xsite_download` | Save one module's new files now | yes |
| `xsite_forums` | Read one module's forums, list threads | yes |
| `xsite_thread` | One thread with its replies | no |
| `xsite_pin_file` | Put a file under Saved in `/files`, or take it off | only if the file was cleared |
| `xsite_recordings` | Zoom recordings, their transcripts and links | no |
| `xsite_get_recording` | Fetch a module's new transcripts now | yes |
| `xsite_watch_recording` | one recording's watch link and passcode, for you to watch it | no |
| `xsite_status` | Is the sign-in still good? | yes |

Search and exam hints cover what the last refresh saved. Hints are picked
by wording, so they can miss things. The text of each file is kept in `files/.text/`, also after the file is cleared.

It cannot sign in, and never sees your password or code: when the session expires, run `node cli/xsite.js login`
yourself, or see [Signing in again by itself](#signing-in-again-by-itself). The command above runs it on your computer;
to use it from the Claude app on a phone, run it as a service with [`deploy/`](../deploy/README.md). What the model reads,
including your marks, is sent to that model.

### The study skill

[`skills/study`](skills/study/SKILL.md) tells Claude how to use these tools as a coach: say *"quiz me on week 5"*,
*"what did I miss in the last lecture"* or *"help me start the project"*. It needs the tools above, and does not write graded work for you.

**Claude app, phone included.** Add the connector first ([`deploy/`](../deploy/README.md)). Then, on a computer:

    cd xsite/skills && zip -r ~/Desktop/study.zip study

1. In [claude.ai](https://claude.ai/settings/capabilities), Settings > Capabilities, turn on code execution.
2. Open [your skills](https://claude.ai/customize/skills/yours), **Add** > **Upload skill** (or **Upload plugin**), choose
   the ZIP and turn the skill on. It belongs to your account, so the phone app has it too.

After a change to the skill, upload it again.

**Claude Code.** Recent versions fetch the skills of your Claude account by themselves. Without that, link the folder,
then use `/study` or plain words:

    mkdir -p ~/.claude/skills && ln -s /absolute/path/to/SIT_Tooling/xsite/skills/study ~/.claude/skills/study

How this works: [custom skills](https://claude.com/docs/skills/how-to), [where skills
load](https://claude.com/docs/plugins/platform-support), [Claude Code](https://code.claude.com/docs/en/skills).

## Why there is no to-do list

There was one, twice. It can only be as good as what lecturers put on xSiTe: many deadlines are never entered, and xSiTe does
not say whether a quiz was done. A list that misses work, or shows work that is finished, is worse than none.
`xsite_overview` and `xsite_module` still show the dates that xSiTe itself lists, as they are.

## What xSiTe hands over

    node scripts/survey.js   # read-only; prints counts and field names, never your marks or anyone's text

On 13 Dec 2026 announcements, grades, assignments and own submissions, quizzes, calendar, forums and posts,
due items, unread counts, the content outline and content files all answered. Final grades returned 404.

## How long does a sign-in last?

Not measured yet. It decides how useful this can be away from the computer.

    node cli/xsite.js status     # one check
    node cli/xsite.js watch 30   # check every 30 minutes until it expires

A check counts as activity, so `watch` measures a session that is kept busy. To measure an idle one, run
`status` once after leaving it alone. `status` says "without the password" when the xSiTe session had ended but
SIT's own sign-in let it back in.

**Open question:** on the server a session once expired in under 13 hours, and the cause is not known. It may be an
idle timeout in xSiTe or in SIT's sign-in, a fixed lifetime, or something else. If it is an idle timeout, a periodic
read-only check (a keep-alive) might avoid most sign-ins; if it is a fixed lifetime, it would not. Comparing `watch`
with an idle `status`, as above, would tell them apart. No keep-alive is built.

## What is stored

- `.env`: your username and password. The password is typed only on `fs.singaporetech.edu.sg`.
- `~/.local/share/sit-xsite/session.json`: xSiTe and SIT sign-in cookies, readable only by you but not
  encrypted. Anyone who copies it may get into your SIT account without a password or code until it expires.
  `logout` deletes the file; it does not end the session at SIT.
- A rejected password blocks further attempts until `unlock`. RBS uses the same account and keeps its own
  block, so after changing your password update both `.env` files.
