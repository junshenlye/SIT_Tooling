# xSiTe

Scope: the user's own modules: snapshot, tasks, files and their text, the file cache, and reading forums.
Layers: `core` does the work, `server` owns the browser and the session, `client` reaches it, `mcp` and `telegram`
are thin. Forum posts name classmates, and `snapshot/` is personal data: read it only when the user asks about it.

- xSiTe is only read. Code for posting a forum reply is still in `core/post.js`, `core/drafts.js` and the server, but
  neither the bot nor MCP offers it. Do not connect it again or add any other write unless the user asks. If they do:
  only the user sends a reply, after a second tap, a post is never retried, and MCP never gets a way to post.
- Never give MCP a way to sign in. Never run `login` or post a reply yourself, and never ask for or enter the user's
  password or code.
- The password goes only to `LOGIN_HOST`, once per sign-in. The Telegram bot may pass on a sign-in code and must not
  keep it. Do not store the authenticator secret.
- The only automatic sign-in is `core/autosignin.js`, off by default: one password attempt for an expired session,
  never a code, and anything that needs the user waits for them. A model can trigger it, so do not loosen its limits
  or add other automatic retries.
- Downloaded files are a cache (`core/retention.js`). Never clear a file that is under Saved (`core/shelf.js`), and
  clear nothing if the list of saved files cannot be read.
- The Telegram bot has two commands, `/files` and `/xsite`. Their names and button prefixes are also listed in
  `../deploy/router/router.js`: change both together.
- Do not assume xSiTe behaves like RBS. Check first. Report incomplete results as incomplete.

Follow the repository rules in [`../AGENTS.md`](../AGENTS.md).
