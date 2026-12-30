# xSiTe

Scope: the user's own modules: snapshot, files and their text, the file cache, and reading forums.
Layers: `core` does the work, `server` owns the browser and the session, `client` reaches it, `mcp` and `telegram`
are thin. Forum posts name classmates, and `snapshot/` is personal data: read it only when the user asks about it.

- xSiTe is only read. Add no writes unless the user asks. If forum replies come back (the old code is in git history):
  only the user sends a reply, after a second tap, a post is never retried, and MCP never gets a way to post.
- Never give MCP a way to sign in. Never run `login` yourself, and never ask for or enter the user's password or code.
- The password goes only to `LOGIN_HOST`, once per sign-in. The Telegram bot may pass on a sign-in code and must not
  keep it. Do not store the authenticator secret.
- The only automatic sign-in is `core/autosignin.js`, off by default: one password attempt for an expired session,
  never a code, and anything that needs the user waits for them. A model can trigger it, so do not loosen its limits
  or add other automatic retries. It runs only for a task that must read xSiTe, never for a status check or to keep a
  session alive: the owner may be signed in elsewhere. What starts a reading: the daily one from the Telegram bot; the
  same one once when the bot starts, if the last good reading is over a day old or there is none; a local read
  (overview, search, hints, module, activity) of a reading over a day old, which starts a refresh in the background, at
  most one an hour and none while one runs (`catchUp`, on in `server/main.js` only); and what the user or a model asks
  for (refresh, download, forums, a missing file). After logout nothing signs in.
- Downloaded files are a cache (`core/retention.js`). Never clear a file that is under Saved (`core/shelf.js`), and
  clear nothing if the list of saved files cannot be read.
- Zoom (`core/zoom.js`, on with `XSITE_ZOOM=1`) uses only the files that Zoom's own Download button gives. Where a host
  switched it off, give the link: never read the player's transcript panel or capture its video. A passcode is used once,
  and never stored or printed. No meeting topic is kept or shown, only its week, kind and numbers. MCP saves no video.
- Sending transcripts by Telegram is an experiment, off unless `XSITE_TRANSCRIPTS=1`. Every transcript holds other
  people's words, stay on the server, and no speaker's name may reach a model: the `file` route, which gives the file as it
  is, is owner-only. `test/names.test.js` measures names shown and words lost. Files that the owner adds (`core/added.js`)
  are owner-only, never cleared, and only those can be removed again.
- Never open an interactive lesson (`ContentService`) or a content page: xSiTe records it as viewed, which is a write.
  Link to it instead.
- Every refresh ends with `core/health.js`. Anything new that is read from xSiTe gets a check there, so that it cannot
  stop working unnoticed. A list that empties without an error counts as a problem.
- A search that went wrong for a person becomes a case in `test/finding.test.js`, with made-up names, before it is fixed.
  `core/finding.js` tries finding on the real files after each refresh. `snapshot/.searches.json` is personal data.
- No to-do list, deadline reminders or dates picked out of texts: the owner removed them, because xSiTe is not kept up to date.
  Do not build them again unless asked.
- The Telegram bot has the commands `/files`, `/xsite` and `/clear`, and takes plain words to find a file. Their names and
  button prefixes, and that sent files come here, are also listed in `../deploy/router/router.js`: change both together.
- Do not assume xSiTe behaves like RBS. Check first. Report incomplete results as incomplete.

Follow the repository rules in [`../AGENTS.md`](../AGENTS.md).
