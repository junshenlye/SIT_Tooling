# RBS architecture

## Layers

```mermaid
flowchart TB
  subgraph You["Your devices"]
    T[Terminal]
    A[AI agent]
  end
  subgraph Server["Homelab container"]
    subgraph L1["1. Interface"]
      CLI[cli]
      MCP[mcp]
    end
    subgraph L2["2. Core entry: index"]
      V[Check input]
    end
    subgraph L3["3. Features"]
      R[rooms, slots]
      B[bookings]
    end
    subgraph L4["4. Access"]
      S[session, login]
      P[portal: read allowlist]
    end
    ENV[(.env)]
    CK[(session.json)]
  end
  SIT[SIT sign-in]
  RBS[RBS]

  T -- SSH --> CLI
  A -- SSH --> MCP
  CLI --> V
  MCP --> V
  V --> S
  S --> R
  S --> B
  R --> P
  P --> RBS
  B --> RBS
  S --> SIT
  ENV -.-> S
  S <-.-> CK
```

## Find a room

```mermaid
sequenceDiagram
  actor U as You
  participant C as CLI or MCP
  participant S as Session
  participant L as SIT sign-in
  participant R as RBS
  U->>C: date, time, size
  C->>C: check input
  C->>S: start browser
  S->>R: open booking page with saved cookies
  alt cookies expired
    S->>L: email and password from .env, once
    alt rejected or MFA
      L-->>U: LOGIN_BLOCKED, no retry
    else accepted
      L-->>S: signed in
    end
  end
  S->>R: search rooms
  S->>R: read schedules, 10 at a time
  R-->>S: half-hour statuses
  S-->>U: free rooms, marked complete, partial or unverified
```
