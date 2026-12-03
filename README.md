# SIT_Tooling

Local Codex MCP tools for discussion-room availability and personal bookings in the SIT Resource Booking System. Google Chrome keeps the sign-in state in a dedicated profile. `.env` can point to that profile or to a local map of authenticated RBS views.

## Sign in and connect Codex

Requires Node.js 22+ and Google Chrome.

```sh
npm install
```

Ask for the room picker directly. A valid saved session runs headlessly. On first use or confirmed expiry, the same call opens the dedicated SIT Chrome window. Complete SIT sign-in and MFA there. The tool detects access to the protected RBS page across tabs and runs the pending search in that browser. You can leave chat alone during sign-in. The only manual step is completing the prompts SIT displays.

For a room request, make one call to `rbs_room_widget` or the relevant room tool. It saves the verified session before starting the room task, so a later search failure still leaves a reusable bundle. For a connection-only request, `connect_sit()` runs the same check, recovery and save flow. A new chat first checks the current profile. If it needs sign-in, the tool restores the bundle and verifies the protected page headlessly before opening a login window. A missing profile can also be rebuilt from the bundle. The 30-second browser idle timeout releases the profile lock while retaining the bundle.

The bundle has a 24-hour reuse window. RBS can revoke it earlier. Network, browser, and verification errors surface separately from sign-in requests. The encrypted file lives under `~/.local/share/sit-tooling/bundles/` and its per-profile AES-256-GCM key under `~/.config/sit-tooling/keys/`. Both files are created with owner-only permissions on macOS and Linux. A process with access to both files can decrypt the bundle. The agent receives a save status.

Configure the local MCP server with the absolute path to this checkout. Allow time for MFA and the subsequent room scan in the same call. Restart the local MCP server after updating its code or timeout. Use the absolute path to Node if it is missing from the client's environment.

```toml
[mcp_servers.sit_tooling]
command = "node"
args = ["/absolute/path/to/SIT_Tooling/src/mcp.mjs"]
tool_timeout_sec = 300
```

| Tool | Use it for |
| --- | --- |
| `rbs_session_status` | Check sign-in and get the next action if the profile is new or expired. |
| `rbs_save_session` | Save the verified session for the next process or chat. |
| `connect_sit` | Check, recover if needed, and save the SIT session in one call. |
| `rbs_find_rooms` | Return up to ten verified continuous windows, filtered by minimum duration, capacity, and optional buildings. |
| `rbs_room_schedule` | Return exact half-hour slot statuses for one room. |
| `snapshot_rooms` | Return the full set of verified matches for the requested window, including coverage and timings. |
| `rbs_room_widget` | Open an interactive room timeline with start time, duration, building, and room selection. |
| `rbs_catalog` | Look up resource types, campuses, buildings, and the time choices on the RBS form. |
| `rbs_search_rooms` | Get room candidates from the search form for troubleshooting. |
| `rbs_list_bookings` | Read bookings from the signed-in user's dashboard. |
| `rbs_booking_portal` | Open RBS for booking actions. |

`rbs_visualize_rooms` takes the structured result of `rbs_search_rooms` or `snapshot_rooms` and returns room counts by building and a room table. It reuses the supplied data with no RBS request, and shows when it was checked and whether coverage is incomplete. For example, ask Codex to search for discussion rooms for a given date and time, then visualize the room results by building.

## Try from the terminal

```sh
node src/cli.mjs status
node src/cli.mjs find 2026-12-10 14:00 16:00 60 8
node src/cli.mjs room 2026-12-10 14:00 16:00 W3-06-07-DR09
node src/cli.mjs widget 2026-12-10 14:00 18:00 8
npm test
```

Replace the example date with a date inside RBS's booking window. The final two `find` arguments are duration in minutes and minimum seats. Use half-hour boundaries in Singapore time. After starting a new Codex chat, ask it to call `rbs_find_rooms` for the same request.

For the widget, ask Codex to run `rbs_room_widget` for a broad window. Clients with MCP Apps support can show the interactive picker inline. Local clients also get an HTML link under `room-pickers/` in this checkout and a five-room preview in chat. Open the picker to see every verified window, then choose a start, duration, and room. Changes within the fetched window use the same snapshot. To change the date or expand the window, run the tool with new inputs. The CLI prints the widget's local file path.

The default availability adapter is derived from `junshenlye/sit-rbs-homelab` at `4bbea479761ba166464ab18cbb95f3f46bd5efa7`. It uses Chrome for the portal's existing read requests and groups room schedules into batches of up to ten. The dedicated Chrome profile and local encrypted bundle handle session reuse. The agent receives connection status and room data.

## Optional dashboard and snapshot mapping overrides

For a custom view, run `npm run inspect:rbs`, sign in, and navigate to the view. Press Enter in the terminal to list control IDs, names, roles, and same-origin link paths. The inspector omits form values, cookies, and link query strings.

Use those screens to fill in `rbs.local.json`. The following example shows the map format with placeholder routes and selectors.

```json
{
  "authPath": "/",
  "authMarker": "#signed-in-navigation",
  "availability": [{
    "location": "Example location",
    "path": "/example/availability?date={date}",
    "readySelector": "#results",
    "date": { "selector": "#current-date", "attribute": "data-date" },
    "rowSelector": "tr.slot",
    "emptySelector": ".no-results",
    "freeStatuses": ["Available"],
    "fields": {
      "room": { "selector": ".room" },
      "start": { "attribute": "data-start" },
      "end": { "attribute": "data-end" },
      "status": { "selector": ".status" }
    }
  }],
  "myBookings": {
    "path": "/example/my-bookings",
    "readySelector": "#bookings",
    "rowSelector": "tr.booking",
    "emptySelector": ".no-bookings",
    "fields": {
      "room": { "selector": ".room" },
      "date": { "selector": ".date" },
      "status": { "selector": ".status" }
    }
  }
}
```

Each availability entry must point to a prefiltered discussion-room view for its location, with a visible ready state and a verified result date. Map readable 24-hour slot boundaries and explicit available statuses. If RBS requires form interaction or exposes availability in another format, adapt `readView` to the observed UI before using that view.

The CLI and MCP use the same sign-in flow.

```sh
npm run snapshot -- 2026-12-10 14:00 16:00
npm test
```
