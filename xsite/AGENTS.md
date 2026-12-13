# xSiTe

Scope: a read-only snapshot of the user's own modules. Built so far: sign-in, the module list, the snapshot, file downloads, forums and MCP. Forum posts name classmates.

- MCP and other thin layers never sign in or take a password or code. `snapshot/` is personal data: read it only when the user asks about it.

- Read-only unless the user asks otherwise.
- Never run `login`, and never ask for or enter the user's password or code.
- The password goes only to `LOGIN_HOST`, once. Do not add automatic retries or store the authenticator secret.
- Do not assume xSiTe behaves like RBS. Check first. Report incomplete results as incomplete.

Follow the repository rules in [`../AGENTS.md`](../AGENTS.md).
