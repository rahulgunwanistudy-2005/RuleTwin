# RuleTwin

> **Test policy before it tests people.**

RuleTwin is a visual policy compiler and population digital twin for scholarships, fellowships, grants, training programs, and benefits. It detects structural policy defects, runs reproducible population simulations, compares immutable versions, and publishes explainable decisions.

## Demonstration result

The seeded policy targets six West African countries but accidentally applies Nigerian pilot regions globally.

| Version | Eligible | Key outcome |
|---|---:|---|
| Broken v1 | 15 / 300 | Five non-Nigerian countries have 0% eligibility |
| Corrected v2 | 85 / 300 | Nigerian region scope applies only inside the Nigeria branch |
| Regression | 70 decisions changed | Every flip has a deterministic side-by-side trace |

## What is implemented locally

- Draggable, keyboard-operable policy graph with a configurable geographic scope.
- Typed deterministic policy compiler and static analyzer.
- Coverage-mismatch, unsupported-field/operator, missing-explanation, impossible-range, and contradiction findings.
- Safe CSV upload with bounds, type validation, immutable checksums, and duplicate snapshot detection.
- A real **Sub0 backend definition** in `sub0/`: 13 models, 27 ABIs, a tenant/role access-control matrix, and a unique-index migration, all authored in the current documented Sub0 syntax.
- A **backend domain contract** (`src/backend/contract.js`) that every HTTP route, the worker, the realtime hub, the reconciler, and the seed call — never SQLite, never raw Sub0 syntax. It is served by a Sub0 adapter (`sub0` mode, authoritative) or a local-reference adapter (SQLite, dev/tests), with a `BACKEND_MODE` factory that fails closed in `sub0` mode and never falls back to SQLite. The full sub0 data-plane (incl. the 15/85/70 benchmark) is proven end-to-end against an in-memory Sub0 emulator with SQLite poisoned: `npm run test:sub0-data-plane`.
- SQLite-backed policies, datasets, runs, durable jobs, results, webhooks, and audit events (the labelled `local-reference` mode).
- Four persisted simulation shards with a real controlled transient failure, checkpointed retry, and insert-once results.
- Authenticated, run-scoped WebSocket progress with polling fallback.
- Golden version comparison and applicant-level traces.
- Optimistic draft revisions and database-enforced published immutability.
- API-key-protected decision endpoint.
- Timestamped HMAC webhook verification with atomic, payload-aware idempotency.
- Structured request logging, correlation IDs, rate limits, security headers, health checks, and a stale-job reconciler.
- Reusable Policy Node SDK, decision-trace schema, templates, CI, Docker, and 31 automated tests.

## Backend modes

RuleTwin runs against one of two backends, selected by `BACKEND_MODE`:

| Mode | Store | Use |
|---|---|---|
| `local-reference` (default) | SQLite | Development and deterministic unit tests |
| `sub0` | Sub0 (PostgreSQL) via HTTPS ABIs | Production / hackathon backend of record |

In `sub0` mode the app **fails closed** without `SUB0_BASE_URL` and **never** reads or writes SQLite
for authoritative records. The Sub0 definition lives in `sub0/`; the Node integration is in
`src/backend/`. Offline validation and the Sub0-specific tests run without any credentials:

```bash
npm run sub0:validate        # offline: validates sub0/ models, ABIs, indexes, policies
npm run test:sub0            # Sub0 contract + adapter + backend-mode + data-plane tests
npm run test:sub0-data-plane # full HTTP data-plane in sub0 mode over the emulator (SQLite poisoned)
```

Against a deployed Sub0 project (see `docs/SUB0_INTEGRATION_REPORT.md` §19):

```bash
npm run sub0:health     # reachability
npm run sub0:bootstrap  # idempotent demo workspace
npm run sub0:verify     # checks hashes/checksum + 15/85/70, writes evidence
```

Required env var names (values never committed): `BACKEND_MODE`, `SUB0_BASE_URL`,
`SUB0_SERVICE_TOKEN`, `SUB0_TIMEOUT_MS`, `SUB0_PUBLISHED_SLUG`, `SUB0_DATASET_STORAGE_URL`. Configured
inside Sub0/LingoQL: `RULETWIN_JWT_KEY`, `RULETWIN_WEBHOOK_SECRET`.

## What is not claimed as complete

- A **deployed** Sub0 backend and a live Sub0-backed benchmark run (the definition, adapter, and
  scripts are implemented and tested; deployment needs a Sub0 account — see
  `docs/SUB0_INTEGRATION_REPORT.md`).
- A verified LingoQL deployment.
- A general-purpose arbitrary-node workflow builder.
- Multi-user cursors/comments, SSO, object-storage integration, threshold-sensitivity analytics, or full reference-set governance.

See `docs/IMPLEMENTATION_COMPLETENESS.md` for the exact matrix.
See `docs/PROJECT_QUALITY_AUDIT.md` for the full seven-phase audit and issue registry.

## Requirements

- Node.js 22.5 or newer. The local reference uses Node's built-in SQLite API, which Node currently labels experimental.
- Three non-placeholder secrets for normal local/Docker operation.

## Local setup

```bash
cp .env.example .env
# Generate and set SESSION_SECRET, WEBHOOK_SECRET, and PUBLISHED_API_KEY.
npm ci --ignore-scripts
npm run seed
npm start
```

The application is available at `http://localhost:8787` by default.

The one-command demo runs an embedded worker. To exercise the separate long-running worker service used by the deployment topology:

```bash
npm run worker
```

For one diagnostic polling cycle:

```bash
npm run worker:once
```

For a quick non-production inspection, the application can generate ephemeral secrets when `PUBLIC_DEMO_MODE=true`; do not rely on generated secrets for deployment.

## Verification

```bash
npm run check
npm audit --omit=dev
```

`npm run check` performs syntax/JSON linting, formatting checks, 31 application tests, 4 SDK tests, and the exact benchmark assertion.

## Docker

```bash
cp .env.example .env
# Replace all secret placeholders.
docker compose up --build
```

The container runs as a non-root user, uses a persistent `/data` volume, has a health check, and is read-only outside declared writable mounts.

## Main flows

1. Compile the broken policy and inspect the geographic coverage warning.
2. Select the pilot-region node and scope it to Nigeria.
3. Upload or select an immutable CSV population snapshot.
4. Run a real asynchronous simulation and watch the recovered shard retry.
5. Compare 15 → 85 eligible and inspect 70 changed decision traces.
6. Publish v2, evaluate an applicant, replay a signed webhook twice, and test immutability.

## Architecture

The `local-reference` path is:

```text
Browser → validated Node API → SQLite durable jobs → worker → WebSocket/polling → deterministic trace
```

The `sub0` path (data-plane wired end-to-end; live deploy pending):

```text
Browser → Node BFF/compiler → backend contract → Sub0 adapter → Sub0 ABIs (PostgreSQL)
                                     ↑ worker, realtime auth, reconciler, seed all use the same contract
```

Sub0 owns all durable state (models, relationships, tenant policies, idempotency); the deterministic
policy compiler/evaluator stays in Node by design. See `docs/ARCHITECTURE.md`,
`docs/SUB0_DATA_PLANE_ROUTE_MATRIX.md`, `docs/SUB0_LIVE_DEPLOYMENT_RUNBOOK.md`,
`docs/SUB0_INTEGRATION_REPORT.md`, `sub0/`, and `lingoql/`.

## Responsible-use boundary

RuleTwin exposes executable logic, structural defects, and measurable effects. It does not certify that a policy is fair, legal, or ethical. Accountable humans remain responsible for policy intent, legal review, data rights, and appeals.
