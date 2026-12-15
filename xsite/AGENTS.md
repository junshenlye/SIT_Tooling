# xSiTe

Scope: finding and reading the user's own modules. Nothing is written to xSiTe.
Layers: `core` does the work, `server` owns the browser and the session, `client` reaches it, `mcp` and `telegram`
are thin. Forum posts name classmates, and `snapshot/` is personal data: read it only when the user asks about it.

- Read-only unless the user asks otherwise. Never give MCP a way to sign in.
- Never run `login`, and never ask for or enter the user's password or code.
- The password goes only to `LOGIN_HOST`, once. The Telegram bot may pass on a sign-in code and must not keep it.
  Do not add automatic retries or store the authenticator secret.
- Keep tool results small: names and refs first, content only when opened.
- Do not rely on teachers to set dates or statuses. Do not assume xSiTe behaves like RBS. Report incomplete
  results as incomplete.

Follow the repository rules in [`../AGENTS.md`](../AGENTS.md).
