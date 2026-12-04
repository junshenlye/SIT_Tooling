# Rules for agents working in this repository

- Never read, print, copy, or commit `.env`, `deploy/data/`, or `session.json`.
- Never ask the user for their password or type it anywhere.
- Never run `unlock` yourself, or retry after `LOGIN_BLOCKED`.
- Do not add booking, cancelling, or submitting actions unless the user asks for that action.
- Tests use fakes. Do not sign in to real SIT systems from tests.
- Keep it small: one user, one core per system, thin CLI and MCP layers. Run `npm test` in the system folder.

Each system folder has its own `AGENTS.md`.
