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

## Required hackathon target

```mermaid
flowchart LR
  Web[LingoQL static/frontend service] --> Sub0[Sub0 backend: models, validation, relationships, policies and interfaces]
  Sub0 --> PG[(Provisioned PostgreSQL)]
  Sub0 --> Queue[(Provisioned queue)]
  Queue --> Workers[LingoQL background workers]
  Workers --> PG
  Workers --> Realtime[LingoQL WebSocket/long-running service]
  Realtime --> Web
  Cron[LingoQL cron reconciler] --> PG
  Uploads[(Supported upload/object storage)] --> Sub0
```

The exact deployable configuration must be generated and validated against the current private Sub0/LingoQL environment. The JSON files in `sub0/` and `lingoql/` preserve behavior and invariants; they intentionally do not pretend to be verified platform manifests.

## Database migration

The local schema records migration version 1. `npm run migrate:down` provides the destructive reverse path only when `ALLOW_DESTRUCTIVE_MIGRATION=true`. Production data migrations must be implemented through the selected Sub0/LingoQL deployment mechanism.
