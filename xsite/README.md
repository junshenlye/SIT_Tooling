# xSiTe

Find anything in your xSiTe modules, from the command line or by asking a model: assignment instructions,
announcements, the text of slides and lab sheets, forum posts, links, grades and dates. It only reads.

| Folder | What it does |
| --- | --- |
| `core/` | sign-in, the sync, file text, trimesters, search |
| `server/` | owns the browser and the saved session; everything goes through `service.js` |
| `client/` | how the other layers reach the server |
| `mcp/` | tools for a model: find and read; no sign-in |
| `telegram/` | sign-in code, sync and status from your phone |
| `cli/` | the same from a terminal |

[`deploy/`](../deploy/README.md) runs it as a service with a Claude connector. The rest of this page runs it on
its own.

## Sign in

You need Node.js 22+, Google Chrome and your SIT account.

    cd xsite
    npm install
    cp .env.example .env && chmod 600 .env   # then put your username and password in it
    node cli/xsite.js login

If SIT asks for a code after the password, type it when prompted; it does not always. If sign-in stops at a step the tool does
not know, `login --show` opens a browser window where you finish it yourself.

## Modules

    node cli/xsite.js modules           # current modules
    node cli/xsite.js modules --all     # including past and closed ones
    node cli/xsite.js modules --json    # plain data, for a model to reformat

"Current" means open to you and inside its start and end dates, if it has any. The list comes from xSiTe's
data interface and is all pages or an error.

## Sync

    node cli/xsite.js sync                     # current trimester, every module
    node cli/xsite.js sync networks            # one module
    node cli/xsite.js sync --term previous     # an older trimester

A sync saves into `snapshot/` (ignored by git), one folder per module: assignment instructions and feedback,
announcements, quizzes, grades, due dates, the content list, forum posts, content files and files attached to
assignments or announcements. Files already saved are skipped. Video, audio, anything over 100 MB, SCORM lessons
and `ContentService` items are not saved. Anything that could not be read is named. These are your marks and your
classmates' names, and files from other people: open them as you would any download.

## Find things

    node cli/xsite.js search routing report            # everything in the current trimester
    node cli/xsite.js search ospf --type brief,file    # brief = assignment instructions
    node cli/xsite.js search recursion --term all
    node cli/xsite.js search quiz --since 2026-12-01
    node cli/xsite.js list                             # modules and how much each holds
    node cli/xsite.js list networks --type forum
    node cli/xsite.js open '42/file/Week%202.pptx#2'   # a ref from search or list
    node cli/xsite.js deadlines

Results are short, ten at a time, and `open` returns one page, slide, thread or 8,000 characters, so a model is
not flooded. PDF, Word, PowerPoint, web pages and code are searchable. Scanned pages and text in pictures are not.

**Trimesters** are worked out from each module's start date (T1 September, T2 January, T3 May). If one is wrong,
write `snapshot/terms.json`, for example `{"INF1001": "AY2026-T1"}`, using the module's code or id.

**Dates** come from what teachers set in xSiTe, which is not always kept up. Search announcements and files too.

## Use it from a model (MCP)

    claude mcp add sit-xsite -- node /absolute/path/to/SIT_Tooling/xsite/mcp/server.js

Then ask in plain words: *"Where does it say how to submit the lab?"*, *"Explain this week's networking slides."*

| Tool | Does | Contacts xSiTe |
| --- | --- | :---: |
| `xsite_search` | Short matches across everything synced | no |
| `xsite_open` | One result, a part at a time | no |
| `xsite_list` | Names and refs | no |
| `xsite_deadlines` | Dates set in xSiTe | no |
| `xsite_sync` | Fetch again | yes |
| `xsite_status` | Is the sign-in still good? | yes |

It cannot sign in: when the session expires, run `node cli/xsite.js login`, or send `/signin` to the bot. What the
model reads, including your marks, is sent to that model.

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

## What is stored

- `.env`: your username and password. The password is typed only on `fs.singaporetech.edu.sg`.
- `~/.local/share/sit-xsite/session.json`: xSiTe and SIT sign-in cookies, readable only by you but not
  encrypted. Anyone who copies it may get into your SIT account without a password or code until it expires.
  `logout` deletes the file; it does not end the session at SIT.
- A rejected password blocks further attempts until `unlock`. RBS uses the same account and keeps its own
  block, so after changing your password update both `.env` files.
