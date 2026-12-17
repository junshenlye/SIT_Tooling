# xSiTe

Scope: the user's own modules: snapshot, tasks, files and their text, forums, and forum replies.
Layers: `core` does the work, `server` owns the browser and the session, `client` reaches it, `mcp` and `telegram`
are thin. Forum posts name classmates, and `snapshot/` is personal data: read it only when the user asks about it.

- The only write to xSiTe is a forum reply, and only the user sends it: from Telegram, after a second tap. Never
  give MCP a way to post or sign in, and never retry a post. Add no other writes unless the user asks.
- Never run `login` or post a reply yourself, and never ask for or enter the user's password or code.
- The password goes only to `LOGIN_HOST`, once per sign-in. The Telegram bot may pass on a sign-in code and must not
  keep it. Do not store the authenticator secret.
- The only automatic sign-in is `core/autosignin.js`, off by default: one password attempt for an expired session,
  never a code, and anything that needs the user waits for them. A model can trigger it, so do not loosen its limits
  or add other automatic retries.
- Do not assume xSiTe behaves like RBS. Check first. Report incomplete results as incomplete.

Follow the repository rules in [`../AGENTS.md`](../AGENTS.md).
