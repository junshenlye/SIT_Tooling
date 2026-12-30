# RBS architecture

This is RBS on its own. How it runs together with xSiTe on a server is in [deploy/](../../deploy/README.md).

```mermaid
flowchart TB
  subgraph Laptop
    CLI[cli]
    MCP[mcp]
  end
  subgraph Phone
    TG[Telegram]
  end
  subgraph Server["Homelab: one process"]
    BOT[telegram bot]
    API[HTTP API + token]
    Q[single queue]
    S[session: warm browser]
    F[rooms, bookings]
    ENV[(.env)]
    CK[(session.json)]
  end
  SIT[SIT sign-in]
  RBS[RBS]

  CLI -- SSH tunnel --> API
  MCP -- SSH tunnel --> API
  TG <-. long polling .- BOT
  BOT --> API
  API --> Q --> S --> F --> RBS
  S -- password, once --> SIT
  ENV -.-> S
  S <-.-> CK
```

## Code layers

```mermaid
flowchart LR
  I[telegram, cli, mcp] --> C[client] -. HTTP .-> S[server] --> K[core] --> RBS[RBS]
```

Every layer may also use `shared/`. No other imports cross layers, except that `rbs unlock` clears the sign-in
block in `core/` directly. `test/layers.test.js` checks this.

## One request

```mermaid
sequenceDiagram
  participant C as Client
  participant A as API
  participant Q as Queue
  participant S as Session
  participant R as SIT and RBS
  C->>A: request + token
  A->>A: check token and input
  A->>Q: wait for turn
  Q->>S: run
  S->>R: open booking page with cookies
  alt session expired
    S->>R: password from .env, once
    Note over S,R: rejected or MFA blocks further tries (a working session lifts an MFA block)
  end
  S->>R: read rooms and schedules
  S-->>C: result marked complete, partial or unverified
```
