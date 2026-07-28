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
- SQLite-backed policies, datasets, runs, durable jobs, results, webhooks, and audit events.
- Four persisted simulation shards with a real controlled transient failure, checkpointed retry, and insert-once results.
- Authenticated, run-scoped WebSocket progress with polling fallback.
- Golden version comparison and applicant-level traces.
- Optimistic draft revisions and database-enforced published immutability.
- API-key-protected decision endpoint.
- Timestamped HMAC webhook verification with atomic, payload-aware idempotency.
- Structured request logging, correlation IDs, rate limits, security headers, health checks, and a stale-job reconciler.
- Reusable Policy Node SDK, decision-trace schema, templates, CI, Docker, and 31 automated tests.

## What is not claimed as complete

- A deployed Sub0 backend.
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

The local path is:

```text
Browser → validated Node API → SQLite durable jobs → worker → WebSocket/polling → deterministic trace
```

The required hackathon target is:

```text
LingoQL frontend → Sub0 backend/policies/APIs → LingoQL queue workers/realtime/cron/resources
```

The second path remains an account-dependent integration. See `docs/ARCHITECTURE.md`, `sub0/`, and `lingoql/`.

## Responsible-use boundary

RuleTwin exposes executable logic, structural defects, and measurable effects. It does not certify that a policy is fair, legal, or ethical. Accountable humans remain responsible for policy intent, legal review, data rights, and appeals.
