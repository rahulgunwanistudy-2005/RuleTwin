# Sub0 live deployment runbook

Status: **Complete locally and fully wired for Sub0 mode. Live Sub0 project verification and
deployment remain pending** (requires a LingoQL account — an external blocker). Everything below
is the exact operator procedure to take the already-wired `BACKEND_MODE=sub0` data-plane live.

The application, worker, reconciler, seed, and every HTTP route already route all authoritative
operations through the backend contract → Sub0 adapter → Sub0 ABIs. No step below changes code;
they configure and verify a real project.

---

## 1. Required account resources

- A **Sub0 / LingoQL** project (signup + the hackathon's `$20` credit) with **PostgreSQL** selected.
- The project's **API base URL** (e.g. `https://api.<project>.sub0.app`).
- A **direct DB connection** (psql) for the one-time unique-index DDL (Sub0 blocks DDL at the API).
- An **object-storage/upload** target for the applicant CSV snapshot (Sub0 uploads →
  `storage.lingoql.com`), producing `SUB0_DATASET_STORAGE_URL`.

## 2. Required environment variables

Names only — never commit values (see `.env.example`):

| Variable | Where | Purpose |
|---|---|---|
| `BACKEND_MODE=sub0` | app/worker host | Selects the Sub0 adapter; fails closed without `SUB0_BASE_URL`. |
| `SUB0_BASE_URL` | app/worker host | Deployed project API origin (no trailing slash). |
| `SUB0_SERVICE_TOKEN` | app/worker host | Service JWT (from `auth-issue-session`) for service_worker/owner calls. |
| `SUB0_TIMEOUT_MS` | app/worker host | Client timeout (default 8000). |
| `SUB0_PUBLISHED_SLUG` | app host | Published endpoint slug (`west-africa-creator-launch-v2`). |
| `SUB0_DATASET_STORAGE_URL` | bootstrap | Object-storage URL for the immutable CSV snapshot. |
| `SESSION_SECRET` | app host | Signs browser session JWTs (BFF). |
| `WEBHOOK_SECRET` | app host | Verifies raw-body webhook HMAC. |
| `PUBLISHED_API_KEY` | app host | Published-evaluation API key (hash stored in `api_keys`). |
| `RULETWIN_JWT_KEY` | **Sub0 dashboard** | Verifies session JWTs inside `$PROTECTED` ABIs. |
| `RULETWIN_WEBHOOK_SECRET` | **Sub0 dashboard** | Optional Sub0-side `HmacSignatureVerifier`. |

## 3. Recreate / import the 13 models

Recreate each `sub0/models/*.json` (flat field maps, documented Sub0 syntax) in the builder:
`organizations, memberships, programs, policy_versions, datasets, simulation_runs,
simulation_jobs, simulation_results, decision_traces, published_endpoints, api_keys,
webhook_events, audit_events`. Validate locally first: `npm run sub0:validate`.

## 4. Recreate / import the ABIs (27)

Recreate each `sub0/abi/*.json` resource. The full set (see `sub0/abi/README.md`):
auth/workspace (`auth-issue-session`, `workspace-bootstrap`, `organization-ensure`,
`program-ensure`, `policy-version-ensure`, `policy-version-get`, `policy-version-list`),
policy (`policy-save-draft`, `policy-publish`), dataset (`dataset-register`, `dataset-get`,
`dataset-list`, `dataset-snapshot`), simulation (`simulation-create`, `simulation-get`,
`simulation-results`, `trace-get`), worker (`worker-claim-job`, `worker-save-checkpoint`,
`worker-insert-result`, `worker-complete-job`, `worker-aggregate-run`), and
published/webhook/audit/cron (`evaluate-published`, `webhook-ingest`, `audit-append`,
`audit-list`, `reconcile-stale-jobs`).

## 5. Apply the unique indexes

Sub0 blocks DDL at the API. Apply `sub0/migrations/001_unique_indexes.sql` with a direct client:

```bash
psql "$SUB0_DIRECT_DB_URL" -f sub0/migrations/001_unique_indexes.sql
```

These back every `ON CONFLICT` (membership, program slug, policy version, dataset checksum, run
idempotency key, job shard, result applicant, endpoint slug, api-key hash, webhook event identity).

## 6. Configure secrets

In the Sub0 dashboard set `RULETWIN_JWT_KEY` and `RULETWIN_WEBHOOK_SECRET`. On the app/worker host
set `SESSION_SECRET`, `WEBHOOK_SECRET`, `PUBLISHED_API_KEY`, `SUB0_SERVICE_TOKEN`. Never place these
in the repo or in `.env.example`.

## 7. Configure dataset storage

Upload the immutable CSV snapshot via Sub0 uploads; set `SUB0_DATASET_STORAGE_URL` to the returned
`storage.lingoql.com` URL. Authoritative dataset metadata (name, checksum, row count, storage URL)
lives in the `datasets` model; applicant bytes are not duplicated into a relational column.

## 8. Run `sub0:health`

```bash
BACKEND_MODE=sub0 SUB0_BASE_URL=... SUB0_SERVICE_TOKEN=... npm run sub0:health
```

Fails closed if unreachable or unconfigured.

## 9. Run `sub0:bootstrap`

```bash
BACKEND_MODE=sub0 SUB0_BASE_URL=... SUB0_SERVICE_TOKEN=... SUB0_DATASET_STORAGE_URL=... npm run sub0:bootstrap
```

Idempotent: ensures org/program, upserts `1-broken`/`2-fixed`, registers the dataset, appends an
audit event. Prints hashes/checksums only.

## 10. Run `sub0:verify`

```bash
BACKEND_MODE=sub0 SUB0_BASE_URL=... SUB0_SERVICE_TOKEN=... npm run sub0:verify
```

Reads policies back from Sub0, checks hashes, runs the deterministic 15/85/70 benchmark, and writes
`docs/sub0-verification.json` (what the architecture-status endpoint reads to report "verified").

## 11. Start the API in Sub0 mode

```bash
BACKEND_MODE=sub0 SUB0_BASE_URL=... SUB0_SERVICE_TOKEN=... npm start
```

The server instantiates the Sub0 adapter, logs a health probe, and serves every route through Sub0.
It never opens SQLite. Missing `SUB0_BASE_URL` → fail-closed startup error `SUB0_CONFIG_MISSING`.

## 12. Start the worker in Sub0 mode

```bash
BACKEND_MODE=sub0 SUB0_BASE_URL=... SUB0_SERVICE_TOKEN=... npm run worker
```

Claims jobs (`FOR UPDATE SKIP LOCKED`), reads the immutable policy + dataset snapshot, evaluates
deterministically, and persists results/checkpoints/aggregate through Sub0. Fails closed without a
service token.

## 13. Run the real benchmark

Create a `1-broken` and a `2-fixed` run against `dataset_demo_300` (UI or `POST /api/simulations`),
let the worker finish, then `GET /api/compare`. Expect **broken 15 / fixed 85 / flips 70** over
**300** rows. The offline check is `npm run benchmark`.

## 14. Capture evidence

`sub0:verify` writes `docs/sub0-verification.json` (verifiedAt, backend descriptor, dataset
checksum, policy hashes, benchmark, run IDs). Fill the placeholders in
`docs/SUB0_INTEGRATION_REPORT.md` §21 with dashboard screenshots and live run IDs.

## 15. Roll back safely

- App: set `BACKEND_MODE=local-reference` (zero data steps; local reference is unchanged).
- Sub0: use the platform's blue-green instant rollback.
- Indexes: reversible via `DROP INDEX` with a direct DB client.

## 16. Troubleshoot common Sub0 errors

| Symptom | RuleTwin code | Likely cause / fix |
|---|---|---|
| Startup refuses in sub0 mode | `SUB0_CONFIG_MISSING` | `SUB0_BASE_URL` unset — set it (no fallback by design). |
| 401 from routes | `AUTH_REQUIRED` | Bad/expired session or service token; re-mint via `auth-issue-session`. |
| 5xx / timeout | `SUB0_UNAVAILABLE` / `BACKEND_TIMEOUT` | Project unreachable; safe retries exhausted; check base URL + status. |
| Publish rejected | `POLICY_HASH_CONFLICT` | Draft changed after validation; recompile then publish. |
| Draft rejected | `REVISION_CONFLICT` | Concurrent edit; reload and re-save. |
| Duplicate webhook w/ new body | `WEBHOOK_EVENT_CONFLICT` | Event ID reused with a different payload (expected). |

## 17. Prove SQLite is not being used

```bash
npm run test:sub0-data-plane   # poisons the SQLite constructor; drives every route via Sub0
```

The test `sub0 mode serves the complete data-plane without opening SQLite` asserts
`backend.database === null`, that no DB file is created, and that no secret appears in status.
Static proof: `grep -RnE "new DB|node:sqlite|DatabaseSync" src services scripts` matches only
`src/database.js` and `src/backend/local-reference-adapter.js`.

## 18. Verify tenant isolation

A browser principal's org is taken from the verified token, never the payload. The data-plane test
`invalid session and cross-tenant access are rejected` forges a token for another org and confirms
`ACCESS_DENIED`. Live check: call `simulation-get` with a token whose `org` claim differs from the
run's organization; it must not return the row.

## 19. Verify immutable publication

`POST /api/publish` requires the current content hash (`POLICY_HASH_CONFLICT` otherwise). After
publish, `POST /api/published/2-fixed/edit` returns `PUBLISHED_VERSION_IMMUTABLE`, and
`policy-save-draft` rejects any edit to a published version. Covered by the data-plane test.

## 20. Verify webhook idempotency

Send the same signed event twice → the second returns the original result (`duplicate: true`).
Send the same event ID with a different payload → `WEBHOOK_EVENT_CONFLICT`. Uniqueness is enforced
by the `(organization_id, provider, external_event_id)` unique index behind `webhook-ingest`.
Covered by the data-plane test.
