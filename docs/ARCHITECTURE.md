# Architecture

## Local audited reference

```mermaid
flowchart LR
  Browser[Accessible browser app] --> API[Validated Node HTTP API]
  API --> DB[(SQLite: policies, datasets, jobs, results, webhooks, audit)]
  API --> WS[Token-scoped WebSocket hub]
  DB --> Worker[Embedded or standalone worker]
  Worker --> DB
  Worker --> WS
  Reconciler[Scheduled reconciler command] --> DB
```

### Execution contract

- The same canonical policy, applicant input, and reference-snapshot identifier produce the same decision and trace hash.
- Published versions require a matching current hash and are immutable in the database layer.
- Queue delivery is treated as at-least-once; `(run_id, applicant_id)` is the result key.
- Webhooks are timestamped, signed, and unique by organization/provider/event ID. Reusing an event ID with another payload is rejected.
- Every request receives a correlation ID and structured completion/rejection log.

### Local limitations

SQLite and the embedded worker make the project immediately runnable and testable, but they are not a substitute for the required Sub0/LingoQL production path. Node's built-in SQLite API is experimental. The standalone worker polls durable jobs until terminated but cannot broadcast through the API process's in-memory WebSocket hub; clients use polling fallback in that topology.

## Sub0 target (data-plane wired end-to-end; live deploy pending)

```mermaid
flowchart LR
  Web[Browser app] --> BFF[Node BFF + deterministic policy compiler]
  BFF --> Contract[Backend domain contract]
  Contract --> Adapter[src/backend Sub0 adapter + client]
  Adapter --> Sub0[Sub0 ABIs: protected sql_query actionables]
  Sub0 --> PG[(Sub0 PostgreSQL: 13 models)]
  Worker[Simulation worker] --> Contract
  Adapter -. FOR UPDATE SKIP LOCKED job claim .-> Sub0
  Realtime[Realtime service] --> Web
  BFF --> Realtime
  Cron[reconcile-stale-jobs cron ABI] --> Sub0
  Uploads[(Sub0 uploads / storage.lingoql.com)] --> Sub0
```

Every authoritative HTTP route, worker action, realtime authorization, reconciler, and seed operation
now routes through a single **backend domain contract** (`src/backend/contract.js`). The route layer
is adapter-independent — it never imports `DB`, executes SQLite, or speaks raw Sub0 ABI syntax. The
contract is served by the **Sub0 adapter** (`BACKEND_MODE=sub0`, authoritative, fail-closed) or the
**local-reference adapter** (SQLite, dev/tests only). An in-memory **Sub0 emulator**
(`src/backend/sub0-emulator.js`) serves the same ABIs so the entire sub0 data-plane — including the
15/85/70 benchmark — is exercised end-to-end without live credentials
(`npm run test:sub0-data-plane`).

The Sub0 backend definition (`sub0/`: 13 models, 27 ABIs, `policies/access-control.json`,
`migrations/001_unique_indexes.sql`) is authored in the current documented Sub0 syntax and validated
offline by `npm run sub0:validate`. The deterministic compiler/evaluator stays in Node. Live
deployment against a Sub0 account is the remaining step; see `docs/SUB0_LIVE_DEPLOYMENT_RUNBOOK.md`,
`docs/SUB0_DATA_PLANE_ROUTE_MATRIX.md`, and `docs/SUB0_INTEGRATION_REPORT.md`.

## Database migration

The local schema records migration version 1. `npm run migrate:down` provides the destructive reverse path only when `ALLOW_DESTRUCTIVE_MIGRATION=true`. Production data migrations must be implemented through the selected Sub0/LingoQL deployment mechanism.
