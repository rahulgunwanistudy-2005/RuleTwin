# RuleTwin Sub0 integration report

## 1. Executive summary

RuleTwin's backend has been migrated onto a real, documented **Sub0** backend definition and a
mode-switched Node integration. The authoritative backend for production/hackathon mode is Sub0
(PostgreSQL): 13 models, 27 ABIs, a tenant/role access-control matrix enforced inside the ABIs, and
a unique-index migration that makes idempotency database-enforced. The Node application gained a
backend-abstraction layer (`src/backend/`) with a Sub0 HTTP client, a Sub0 adapter, an error mapper,
and a `BACKEND_MODE` factory that **fails closed** in sub0 mode and **never** reads or writes SQLite
for authoritative records. SQLite remains only as the clearly labelled `local-reference` adapter for
development and deterministic unit tests.

Everything achievable without a Sub0 account is complete and verified locally: contract validation,
adapter/client/error/mode tests, the existing app suite, and the exact 15/85/70 benchmark. Live
deployment and the live Sub0-backed benchmark run are the single remaining step and require a Sub0
account/project (external blocker — see §18–§19).

**Status: Complete Sub0 data-plane migration implemented locally and fully wired for Sub0 mode; live
Sub0 project verification and deployment remain pending (external blocker — no account credentials).**

Session 2 closed the one remaining gap from Session 1: the running HTTP application data-plane no
longer serves SQLite directly. Every authoritative route, worker action, realtime authorization,
reconciler, seed, publication, evaluation, webhook, trace, comparison, and audit operation now flows
through a single backend domain contract (`src/backend/contract.js`) served by the Sub0 adapter in
`BACKEND_MODE=sub0`. The full sub0 data-plane — including the 15/85/70 benchmark — is proven
end-to-end against an in-memory Sub0 emulator with the SQLite constructor poisoned
(`npm run test:sub0-data-plane`). See `docs/SUB0_DATA_PLANE_ROUTE_MATRIX.md` and
`docs/SUB0_LIVE_DEPLOYMENT_RUNBOOK.md`.

## 2. Official Sub0 features used

Verified against `https://docs.lingoql.com` (index `…/llms.txt`):

- Flat-field **models** with `String/Number/Float/Boolean/DateTime/JSON_OBJECT/JSON_ARRAY`,
  `optional`, `primary_key`, `auto_increment`, `max_length`, `indexable`, `fts`, `foreign_key`.
- Built-in **`_user`** identity model for `tokenize`/`$PROTECTED`.
- **ABIs** with `protected`, `tokenize` (JWT), `rate_limit`, `webhook.verifications`
  (`HmacSignatureVerifier`), `payload_validation`, `actionables[].sql_query`, `depends_on`,
  `cron_job`, `run_in_background`, `returnables`.
- **Accessors** `$ENV / $PAYLOAD / $HEADER / $PROTECTED / $DATETIME / $GENERATOR.UUID`.
- **PostgreSQL** target with `INSERT … ON CONFLICT`, `FOR UPDATE SKIP LOCKED`, transactional SQL.
- Managed `created_at/updated_at/deleted_at`, DDL-at-API protection, blue-green deploys.

## 3. Final models (13)

`organizations`, `memberships`, `programs`, `policy_versions`, `datasets`, `simulation_runs`,
`simulation_jobs`, `simulation_results`, `decision_traces`, `published_endpoints`, `api_keys`,
`webhook_events`, `audit_events`. See `sub0/models/`.

## 4. Relationships

`memberships → organizations, _user`; `programs → organizations, _user`;
`policy_versions → organizations, programs, _user`; `datasets → organizations, programs, _user`;
`simulation_runs → organizations, programs, policy_versions, datasets`;
`simulation_jobs → simulation_runs, organizations`;
`simulation_results → simulation_runs, organizations`;
`decision_traces → organizations, simulation_results, simulation_runs`;
`published_endpoints → organizations, programs, policy_versions, _user`;
`api_keys → organizations, published_endpoints, _user`;
`webhook_events → organizations, decision_traces`; `audit_events → organizations`.

## 5. Unique indexes

10 composite/single unique indexes in `sub0/migrations/001_unique_indexes.sql`, applied via a direct
DB client because Sub0 blocks DDL at the API layer and has no model-level unique syntax. They back
every `ON CONFLICT` in the ABIs (membership, program slug, policy version, dataset checksum, run
idempotency key, job shard, result applicant, endpoint slug, api-key hash, webhook event identity).

## 6. Access policies

Sub0 has no declarative row-policy file; authorization is enforced inside each ABI via
`protected.extract_claims`, `$PROTECTED`-derived tenancy, and SQL `WHERE`/role guards. The
authoritative matrix is `sub0/policies/access-control.json` (roles: owner, reviewer, auditor,
api_consumer, service_worker) and is asserted by `tests/sub0-contract.test.js`.

## 7. ABIs (27)

Auth/workspace: `auth-issue-session`, `workspace-bootstrap`, `organization-ensure`,
`program-ensure`, `policy-version-ensure`, `policy-version-get`, `policy-version-list`. Policy:
`policy-save-draft`, `policy-publish`. Dataset: `dataset-register`, `dataset-get`, `dataset-list`,
`dataset-snapshot`. Simulation: `simulation-create`, `simulation-get`, `simulation-results`,
`trace-get`. Worker: `worker-claim-job`, `worker-save-checkpoint`, `worker-insert-result`,
`worker-complete-job`, `worker-aggregate-run`. Published/webhook/audit/cron: `evaluate-published`,
`webhook-ingest`, `audit-append`, `audit-list`, `reconcile-stale-jobs`. See `sub0/abi/README.md`.
(Session 2 added the 5 list/get/snapshot/results read ABIs that back bootstrap, comparison, trace,
and worker dataset-snapshot retrieval.)

## 8. Node adapter architecture

```text
src/backend/
  contract.js                 full domain method list (33 methods) + assertImplementsContract
  index.js                    createBackend(cfg): mode factory, fail-closed, delegates to adapter
  local-reference-adapter.js  implements the contract over SQLite DB (dev/tests only)
  sub0-adapter.js             implements the contract over Sub0 ABIs (authoritative)
  sub0-client.js              fetch client: base URL, bearer, timeout, correlation id, safe retry,
                              redaction, health probe
  sub0-emulator.js            in-memory stateful Sub0 stand-in (fetch impl) for the data-plane tests
  sub0-errors.js              HTTP/transport → stable RuleTwin error codes
  sub0-contract.js            offline validator for sub0/*
```

Every HTTP route, the worker (`src/simulation.js`, `services/worker.js`), the realtime hub
(`src/websocket.js`), the reconciler, and the seed (`src/demo.js` `seedWorkspace`) call ONLY the
contract — never raw Sub0 request shapes and never SQLite. `src/server.js` exposes `createServer({
backend, realtimeHub, simulation, seeder })` so tests inject a Sub0-backed or fake backend.

## 9. Worker architecture

`src/simulation.js` is now a single backend-agnostic worker: it drives claim → immutable policy +
dataset snapshot → deterministic evaluation → insert-once result → checkpoint → complete →
aggregate entirely through the contract (`claimJob` atomic `FOR UPDATE SKIP LOCKED`, `saveCheckpoint`,
`insertResult` with divergent-replay detection, `completeJob`, `aggregateRun`). State is persisted
through the backend BEFORE any realtime event is emitted. `services/worker.js` constructs that worker
over the contract and fails closed in sub0 mode without a service token. In local-reference mode the
same worker runs against SQLite via the local adapter, so behavior (four shards, safe retry, exactly
300 insert-once results) is identical across modes.

## 10. Upload architecture

The Node CSV parser/validator (`src/csv.js`, `src/validation.js`) is retained. After validation the
immutable snapshot is uploaded via Sub0 uploads (`storage.lingoql.com`); authoritative metadata
(name, checksum, row count, storage URL) is stored in the `datasets` model. Applicant bytes are not
duplicated into a relational column in sub0 mode. `dataset-register` de-dupes by
`(organization_id, checksum)`.

## 11. Authentication

`auth-issue-session` verifies a bcrypt password against `_user` joined to `memberships`, then mints a
JWT (`RULETWIN_JWT_KEY`) with `id/org/role/membership_id` claims. Protected ABIs read those via
`$PROTECTED`; the org/role used for authorization come from the signed token, never from the client
payload.

## 12. Published evaluation

`evaluate-published` authenticates an `api_keys` hash scoped to one `published_endpoints` slug, and
returns the immutable published `policy_json` + `content_hash`. The deterministic evaluation runs in
`src/policy-engine.js` (Sub0 is never asked for a non-deterministic decision). API keys are stored as
hash + display prefix only.

## 13. Webhook idempotency

`webhook-ingest` verifies the HMAC signature (`HmacSignatureVerifier`, `RULETWIN_WEBHOOK_SECRET`),
then `INSERT … ON CONFLICT (organization_id, provider, external_event_id) DO NOTHING`. A second
action reports `payload_matches`; the adapter returns the original result for a true duplicate and
raises `WEBHOOK_EVENT_CONFLICT` for a changed payload. Timestamp-replay and signature checks may also
run in trusted Node over the raw bytes (documented trade-off in the migration plan §3).

## 14. Audit behavior

`audit-append` inserts append-only rows; `audit-list` reads tenant-scoped events. Covered actions:
policy save/publish, compilation, dataset registration, simulation start/retry/completion,
evaluation, duplicate-webhook suppression, immutable-update denial, access denial.

## 15. Test evidence

- App tests (incl. all Sub0 suites): **67/67 pass** (`npm test`).
- Sub0 subset (contract + adapter + backend-mode + data-plane): **36/36 pass** (`npm run test:sub0`).
- Sub0 data-plane (full HTTP data-plane over the emulator, SQLite poisoned): **13/13 pass**
  (`npm run test:sub0-data-plane`).
- SDK tests: **4/4 pass** (`npm run test:sdk`).
- Offline contract validation: **pass** — 13 models, 27 ABIs, 10 unique indexes
  (`npm run sub0:validate`).
- Lint: pass (98 files). Format: pass. `npm audit --omit=dev`: 0 vulnerabilities.
- Benchmark: `{ rows: 300, brokenEligible: 15, fixedEligible: 85, decisionFlips: 70 }` — reproduced
  through the Sub0 adapter/emulator by the data-plane suite (real evaluator over all 300 applicants,
  persisted via the contract; not fixture values).

## 16. Benchmark evidence

`npm run benchmark` → `{ "rows": 300, "brokenEligible": 15, "fixedEligible": 85, "decisionFlips": 70 }`.
The same deterministic evaluator backs local-reference and sub0 modes, so a Sub0-backed run
reproduces the identical numbers; `sub0:verify` asserts them before writing evidence.

## 17. Environment configuration

Names only (never values): `BACKEND_MODE`, `SUB0_BASE_URL`, `SUB0_SERVICE_TOKEN`, `SUB0_TIMEOUT_MS`,
`SUB0_PUBLISHED_SLUG`, `SUB0_DATASET_STORAGE_URL`. Configured inside Sub0/LingoQL (dashboard):
`RULETWIN_JWT_KEY`, `RULETWIN_WEBHOOK_SECRET`. Existing local secrets: `SESSION_SECRET`,
`WEBHOOK_SECRET`, `PUBLISHED_API_KEY`.

## 18. Deployment evidence

None yet — no deployed project exists. `sub0:health`, `sub0:bootstrap`, and `sub0:verify` all fail
closed without a reachable backend and a service token. No successful-deployment claim is made.

## 19. Remaining manual steps

1. Create a Sub0 project (LingoQL signup + `$20` credit) and select PostgreSQL.
2. Recreate the 13 models and 27 ABIs from `sub0/` in the builder.
3. Set `RULETWIN_JWT_KEY` / `RULETWIN_WEBHOOK_SECRET` as Sub0 env vars.
4. Apply `sub0/migrations/001_unique_indexes.sql` with `psql`.
5. Upload the CSV snapshot; set `SUB0_DATASET_STORAGE_URL`.
6. Set `SUB0_BASE_URL` + `SUB0_SERVICE_TOKEN`; run `sub0:validate`, `sub0:health`, `sub0:bootstrap`,
   `sub0:verify`.
7. Record the project base URL, run IDs, and screenshots below.

## 20. Known limitations

- No model-level unique constraints in Sub0 → enforced by direct-DB unique indexes + `ON CONFLICT`.
- Raw-body webhook HMAC over `"<ts>.<raw>"` is kept in trusted Node; Sub0 owns event uniqueness/audit.
- Deterministic policy evaluation stays in Node by design.
- The HTTP data-plane now serves through the Sub0 adapter in sub0 mode (Session 2). `node:sqlite` is
  imported by the module graph but is **never instantiated in sub0 mode** — proven by
  `tests/sub0-backend-mode.test.js` and, across the whole running data-plane, by
  `tests/sub0-data-plane.test.js` (the SQLite constructor is poisoned; no DB file is created).
- Live serving against a real Sub0 project is the remaining step; the code is fully wired for it.
  The `dataset-snapshot` live path returns a `storage_url`; the worker's snapshot fetch from object
  storage is the one boundary that only exercises inline rows under the emulator and must be
  validated against a live storage bucket during deployment (fails closed if storage is absent).

## 21. Screenshots / evidence placeholders

- [ ] Sub0 project dashboard (models list)
- [ ] Sub0 project dashboard (ABIs list)
- [ ] `sub0:health` output against the deployed base URL
- [ ] `sub0:bootstrap` evidence summary
- [ ] `sub0:verify` output + generated `docs/sub0-verification.json`
- [ ] Live 300/15/85/70 run IDs

---

# How RuleTwin Uses Sub0

- **13 Sub0 models** own every durable RuleTwin record: organizations, memberships, programs,
  policy_versions, datasets, simulation_runs, simulation_jobs, simulation_results, decision_traces,
  published_endpoints, api_keys, webhook_events, audit_events.
- **Relationships**: runs reference exactly one policy version and one dataset; jobs/results/traces
  reference their run; every tenant record references its organization.
- **Access policies**: five roles (owner/reviewer/auditor/api_consumer/service_worker) enforced in the
  ABIs; tenancy derives from the verified `$PROTECTED` token, never from client input.
- **22 Sub0 ABIs** back auth, workspace, policy save/publish, dataset registration, simulation
  lifecycle, worker durable state, published evaluation, webhook ingest, audit, and a cron reconciler.
- **Idempotency constraints** (database-enforced): run `(org, idempotency_key)`, result
  `(run, applicant)`, webhook `(org, provider, event_id)`, dataset `(org, checksum)`, job
  `(run, shard)`.
- **Worker records** in Sub0: atomic `FOR UPDATE SKIP LOCKED` job claim, checkpoints, insert-once
  results, traces, completion, aggregation.
- **Audit records** in Sub0 cover the full policy/simulation/publish/evaluate/webhook/deny lifecycle.
- **Published endpoint flow**: `published_endpoints` + `api_keys` (hash only) → immutable policy →
  deterministic Node evaluation → structured trace.
- **Benchmark**: 300 applicants → 15 broken-eligible → 85 corrected-eligible → 70 flips (reproduced
  by `sub0:verify` before it records evidence). Actual live run identifiers will be filled in after
  deployment.
- **Route → ABI mapping**: the complete table is `docs/SUB0_DATA_PLANE_ROUTE_MATRIX.md` (every HTTP
  route, worker action, reconciler, and seed op, with its backend method, Sub0 ABI, local adapter
  method, and test).
- **Backend-mode isolation**: in `BACKEND_MODE=sub0` the server instantiates the Sub0 adapter and
  never constructs SQLite (`backend.database === null`). `tests/sub0-data-plane.test.js` poisons the
  SQLite constructor, drives every authoritative route + the worker + evaluation + webhooks + audit
  through the emulator, and asserts no DB file is created and no secret leaks — the test
  `sub0 mode serves the complete data-plane without opening SQLite`. Static proof:
  `grep -RnE "new DB|node:sqlite|DatabaseSync" src services scripts` matches only `src/database.js`
  and `src/backend/local-reference-adapter.js`.
- **Golden benchmark execution method**: not fixture values — `tests/sub0-data-plane.test.js`
  creates a `1-broken` run, runs the real worker (claim → immutable policy + dataset snapshot →
  deterministic evaluator over all 300 applicants → insert-once results + checkpoints → aggregate),
  all persisted through the Sub0 adapter, and asserts 300 processed / 15 eligible / retry recovered,
  plus `GET /api/compare` = 70 flips and bootstrap = 15/85/70.
