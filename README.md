# SIT Tooling

Personal tools that cut friction in SIT systems. One user, run on a laptop or a homelab server.

| Folder | System | State |
| --- | --- | --- |
| [RBS](RBS/) | Resource Booking System, discussion rooms | In use: Telegram, MCP and command line |
| [xsite](xsite/) | xSiTe | Not started |
| [IN4SIT](IN4SIT/) | IN4SIT | Not started |

## Layout rule

One folder per system, and it owns everything for that system: code, tests, docs, settings files and deployment.
Systems do not import from each other. Only repository-wide rules live at the root ([AGENTS.md](AGENTS.md)).
