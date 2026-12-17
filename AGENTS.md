# Rules for agents working in this repository

- Never read, print, copy, or commit `.env`, `telegram.env`, `deploy/data/`, or `session.json`, in any folder.
- Never ask the user for their password or type it anywhere.
- Never run `unlock` yourself, or retry after `LOGIN_BLOCKED`.
- Do not add booking, cancelling, or submitting actions unless the user asks for that action.
- Tests use fakes. Do not sign in to real SIT systems from tests.
- Keep it small: one user, one core per system, thin CLI and MCP layers. Run `npm test` in the system folder.

## Layout

- One folder per system (`RBS/`, `xsite/`, `IN4SIT/`). Its code, tests, docs, settings files and deployment
  all live inside it.
- A system never imports from another. If two truly need the same code, ask the user before sharing it.
- Nothing belonging to one system goes at the root.
- `deploy/` runs the systems together on the home server. It holds no system code, and `deploy/secrets/` is never
  read or committed (only `*.example`). Run `npm test` in `deploy/hub` and in `deploy/router`.

Each system folder has its own `AGENTS.md`.
