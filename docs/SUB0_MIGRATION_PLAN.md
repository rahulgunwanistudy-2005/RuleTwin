# RuleTwin → Sub0 migration plan

Status: **living plan**. Authored during the `platform/sub0-production-backend` migration.
Baseline captured before any change: `npm test` = **31/31 pass**, `npm run test:sdk` = **4/4 pass**,
`npm run benchmark` = **`{ rows: 300, brokenEligible: 15, fixedEligible: 85, decisionFlips: 70 }`**.

This document is the authoritative reconnaissance and plan for replacing RuleTwin's local
Node/SQLite reference backend with a real [Sub0](https://sub0.app) backend for the
*Zero to Query: LingoQL* hackathon. It records what was verified against the current official
Sub0 documentation, the exact capability gaps discovered, and the phased implementation.

## 1. Source of truth for Sub0 syntax

All Sub0 syntax in this repository was checked against the current official documentation at
`https://docs.lingoql.com` (index: `https://docs.lingoql.com/llms.txt`). The pages consulted:

| Topic | Page |
|---|---|
| Model anatomy / field types | `sub0/creating-database-models/anatomy-of-models` |
| Full model example | `sub0/creating-database-models/creating-models` |
| Relationships / foreign keys | `sub0/creating-database-models/table-relationships` |
| Indexing / full-text search | `sub0/creating-database-models/indexing` |
| Endpoint / ABI structure | `sub0/apis-abi/structure` |
| Accessors | `sub0/apis-abi/accessors` |
| Payload validation | `sub0/apis-abi/payload-validation` |
| Authentication / tokenize / protected | `sub0/apis-abi/authentication` |
| Action chaining (`depends_on`) | `sub0/apis-abi/action-chaining` |
| Webhooks / HMAC verification | `sub0/apis-abi/webhooks` |
| Queueing / delayed work | `sub0/apis-abi/queueing` |
| Cron jobs | `sub0/apis-abi/cron-jobs` |
| File uploads | `sub0/apis-abi/file-uploads` |
| Client requests / base URL | `sub0/apis-abi/making-api-requests` |
| Env variables | `sub0/managing-env.-variables` |
| Timestamps / soft delete / DDL protection | `sub0/extras` |

**The pre-existing `sub0/` JSON files were NOT valid Sub0.** They used a `{ "table", "fields",
"constraints":[{"unique":[…]}] }` shape and an ABI `insert_if_absent` / `unique_by` /
`accessor:"queue"` vocabulary that does not exist in the product. They are replaced by files that
follow the documented syntax. See §5 for the exact contract-validity assessment.

## 2. Verified Sub0 capability findings

- **Model files** are a flat JSON map of `field -> definition`. There is no `table` wrapper.
  Field `type` is one of `String | Number | Float | Boolean | DateTime | JSON_OBJECT | JSON_ARRAY`.
  Field properties: `optional` (fields are required by default), `primary_key`, `auto_increment`,
  `max_length`, `indexable`, `fts`, `foreign_key: { of, key }`, `properties` (for `JSON_OBJECT`),
  `property_type` (for `JSON_ARRAY`).
- **A built-in `_user` model** exists and is the identity anchor for `tokenize`/`$PROTECTED`.
- **Databases:** MongoDB, MySQL/MariaDB, PostgreSQL. RuleTwin selects **PostgreSQL** (relational
  integrity, `ON CONFLICT` upserts, transactional multi-statement SQL, `SELECT … FOR UPDATE`).
- **Timestamps / soft delete:** `created_at` / `updated_at` / `deleted_at` are managed by Sub0
  (`with_timestamps`, `soft_delete`). These are reserved names.
- **Endpoints (ABIs)** have top-level keys `id`, `resource`, `protected`, `tokenize`,
  `rate_limit`, `webhook`, `queue`, `run_in_background`, `expose_mcp`, `actionables[]`,
  `returnables[]`. Each actionable has `id`, `mode` (`QUERY`, `HTTPREQUEST`, `NO_OP`, …),
  `sql_query { query, parameters[] }`, `http`, `payload_validation[]`, `hashables[]`,
  `verify_hashables[]`, `depends_on[]`, `returnables[]`, `retries`, `queue`,
  `broadcast_websocket_message`, `cron_job { execution_interval }`.
- **Accessors:** `$ENV.`, `$PAYLOAD.`, `$HEADER.` (`$HEADER.ip`), `$PROTECTED.` (verified token
  claims), `$DATETIME`, `$GENERATOR.UUID` (also ULID/KSUID/NANOID/…). Query-string params are
  merged into the payload as strings.
- **Auth:** `tokenize { type: JWT|PASETO, algorithm, expiration, encryption_key: $ENV.*,
  custom_claim_fields[], property_name }`; protect endpoints with
  `protected { provide_as, extract_claims[] }`. The docs are explicit: *trust `$PROTECTED.id`, not
  a user id from the payload.*
- **Webhooks:** `webhook.verifications.HmacSignatureVerifier { sig_header, secret_key, algorithm }`
  (or `HeaderTokenVerifier`). The raw provider payload arrives via `$PAYLOAD`.
- **Async:** actionable/resource `queue { delay, priority }` + `retries`; `cron_job` uses a 6-field
  cron expression.
- **Client contract:** `POST https://api.<domain>/<resource-or-id>`. POST works for every endpoint;
  other verbs are opt-in. Auth header default `Authorization: Bearer <token>` or a custom header via
  `provide_as`. Uploads are `multipart/form-data`; the response returns a
  `storage.lingoql.com` URL, `file_size`, and `dominant_color`.
- **DDL protection:** Sub0 blocks `DROP/TRUNCATE/ALTER/RENAME` at the API layer; schema-level DDL
  (including creating a `UNIQUE INDEX`) must be run with a direct DB client.

## 3. Unsupported / ambiguous capabilities (and the safe alternative used)

| Capability RuleTwin needs | Sub0 support | Safe documented alternative |
|---|---|---|
| Model-level **unique constraints** (idempotency key, `(run,applicant)`, webhook event) | **Not supported** in model syntax (only `indexable`/`fts`). | Enforce in the ABI with Postgres `INSERT … ON CONFLICT (…) DO NOTHING RETURNING …` and a follow-up read; back it with a real `CREATE UNIQUE INDEX` applied via direct DB client (`sub0/migrations/001_unique_indexes.sql`). Uniqueness is therefore **database-enforced**, not merely app-checked. |
| **Atomic job claim** for workers | No single documented "claim" primitive. | `UPDATE simulation_jobs SET status='running', attempts=attempts+1 WHERE id=(SELECT id … WHERE status IN ('queued','retrying') ORDER BY … FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *` — a single atomic statement. Documented in `sub0/abi/worker-claim-job.json`. |
| **Idempotency-conflict semantics** (same key, different inputs → 409) | `ON CONFLICT DO NOTHING` returns no row on conflict; it cannot by itself distinguish "same inputs" from "different inputs". | Two-step in one action chain: conflict-insert, then read the existing row and compare `input hash`; the ABI returns the original run on a match and a `IDEMPOTENCY_CONFLICT` on a mismatch. Mirrors the local SQLite behavior. |
| **Raw-body HMAC over the exact received bytes** | Sub0 exposes parsed `$PAYLOAD`; RuleTwin's webhook HMAC is computed over `"<timestamp>.<raw>"`. | Two supported options, both documented: (a) Sub0 `HmacSignatureVerifier` over the provider body, or (b) keep signature verification in trusted Node (raw bytes) and persist **event uniqueness + audit** in Sub0. RuleTwin uses (b) and records the trade-off; event dedup/audit state is authoritative in Sub0. |
| **Object storage for the CSV snapshot** | Sub0 file uploads store to `storage.lingoql.com` and return a URL + checksum-adjacent metadata. | Store the immutable snapshot via Sub0 uploads (or an upload actionable) and keep **authoritative dataset metadata + checksum + row count** in the `datasets` model. Applicant bytes are not duplicated into a relational column in Sub0 mode. |
| **Exact table name for a model** | Docs show a `_user` model mapping to a `users` table; custom-model → table naming is not spelled out. | Model file names use the table name RuleTwin's SQL targets; this assumption is flagged for confirmation in the Sub0 builder during deployment. |

None of these gaps is worked around by silently simulating unsupported behavior. Each is either
database-enforced or performed by a documented Sub0 primitive, with the residual manual step
(the `CREATE UNIQUE INDEX` DDL) called out explicitly.

## 4. Route → model / table responsibility mapping

### 4.1 Current SQLite responsibility matrix

| Concern | Current implementation |
|---|---|
| Tenancy | `organizations` table; org id from signed session |
| Policy versions | `policies (organization_id, version)` with `revision`, `hash`, `status` |
| Datasets | `datasets` with `(organization_id, checksum)` unique, rows in `rows_json` |
| Runs | `runs` with `(organization_id, idempotency_key)` unique |
| Jobs (shards) | `jobs` with `(run_id, shard_index)` unique, `checkpoint`, `attempts` |
| Results | `results` PK `(run_id, applicant_id)`, `hash` for insert-once |
| Traces | stored inside `results.trace` JSON |
| Webhooks | `webhooks` PK `(organization_id, provider, event_id)`, `payload_hash` |
| Audit | `audit` append-only |

### 4.2 Target Sub0 responsibility matrix

| Concern | Target Sub0 owner |
|---|---|
| Tenancy | `organizations` model + `memberships` (user↔org, role) |
| Policy versions | `policy_versions` model; publish immutability enforced in ABI + status guard |
| Datasets | `datasets` model (metadata + checksum); bytes via Sub0 uploads |
| Runs | `simulation_runs` model; idempotency via `ON CONFLICT` + input-hash compare |
| Jobs | `simulation_jobs` model; atomic claim via `FOR UPDATE SKIP LOCKED` |
| Results | `simulation_results` model; insert-once via `ON CONFLICT` + trace-hash compare |
| Traces | `decision_traces` model (1 row per result/evaluation) |
| Published API | `published_endpoints` + `api_keys` (hash + prefix only) |
| Webhooks | `webhook_events` model; dedup via unique `(org,provider,external_event_id)` |
| Audit | `audit_events` append-only model |

### 4.3 Existing HTTP route → Sub0 ABI

| Route (Node) | Sub0 resource (ABI) |
|---|---|
| `GET /api/bootstrap` | `workspace-bootstrap` |
| `POST /api/compile` | (stays in Node compiler; no persistence) |
| `PUT /api/policies/:v` | `policy-save-draft` |
| `POST /api/publish` | `policy-publish` |
| `POST /api/datasets` | `dataset-register` (+ Sub0 upload) |
| `POST /api/simulations` | `simulation-create` |
| `GET /api/simulations/:id` | `simulation-get` |
| `GET /api/compare` | `simulation-compare` |
| `GET /api/traces/:run/:app` | `trace-get` |
| worker claim/checkpoint/result | `worker-claim-job`, `worker-save-checkpoint`, `worker-insert-result`, `worker-complete-job`, `worker-aggregate-run` |
| `POST /api/v1/evaluate/:endpoint` | `evaluate-published` |
| `POST /api/v1/webhooks/:endpoint` | `webhook-ingest` (event identity + audit) |
| `GET /api/audit` | `audit-list` (append via `audit-append`) |

### 4.4 Local table → Sub0 model migration status

| Existing responsibility | Current implementation | Target Sub0 model/ABI | Migration status |
|---|---|---|---|
| Organizations | SQLite `organizations` / local seed | `organizations` model | Model authored (real syntax); live deploy pending |
| Memberships | signed-session role only | `memberships` model | Model authored |
| Programs | implicit (single demo) | `programs` model | Model authored |
| Policy versions | SQLite `policies` | `policy_versions` model + `policy-*` ABIs | Model + ABI authored |
| Datasets/uploads | SQLite `datasets` + inline rows | `datasets` model + Sub0 upload | Model + ABI authored |
| Simulation runs | SQLite `runs` | `simulation_runs` + `simulation-create` | Model + ABI authored |
| Simulation jobs | SQLite `jobs` | `simulation_jobs` + `worker-claim-job` | Model + ABI authored |
| Simulation results | SQLite `results` | `simulation_results` + `worker-insert-result` | Model + ABI authored |
| Decision traces | inline `results.trace` | `decision_traces` model | Model authored |
| Published endpoint | route constant | `published_endpoints` model + `evaluate-published` | Model + ABI authored |
| API keys | single env key | `api_keys` model (hash+prefix) | Model authored |
| Webhook uniqueness | SQLite unique `(org,provider,event)` | `webhook_events` + unique index + ABI | Model + ABI + index authored |
| Audit | SQLite `audit` | `audit_events` + `audit-append` | Model + ABI authored |

## 5. Existing `sub0/` contract validity assessment

| File | Verdict | Reason |
|---|---|---|
| `sub0/models/*.json` (old shape) | **Invalid** | `table`/`fields`/`constraints[unique]` is not Sub0 model syntax; rewritten to flat field maps. |
| `sub0/abi/create-simulation.json` (old) | **Invalid** | `accessor:"authorize"/"database"/"queue"`, `insert_if_absent`, `unique_by` are invented. Rewritten to `actionables` with `sql_query` + `depends_on`. |
| `sub0/abi/signed-webhook.json` (old) | **Invalid** | `verify_hmac` accessor / `http.call service` invented. Rewritten to real `webhook.verifications` + `sql_query`. |
| `sub0/policies/tenant-policies.json` (old) | **Partly conceptual** | Sub0 has **no declarative row-policy file**; tenant isolation is enforced inside each ABI via `$PROTECTED` + SQL `WHERE`. Replaced by `sub0/policies/access-control.json` describing the enforced matrix, and enforced in the ABIs. |

## 6. Implementation phases

0. **Recon + plan** (this doc). ✔ baseline recorded.
1. **Models** — 13 models in real Sub0 syntax + `001_unique_indexes.sql`.
2. **Access control** — role/tenant matrix enforced in ABIs; documented in `access-control.json`.
3. **ABIs** — workspace, policy, dataset, simulation, worker, evaluate, webhook, audit endpoints.
4. **Node integration** — `src/backend/` contract + local-reference adapter + Sub0 client/adapter
   + error mapping + `BACKEND_MODE` factory (fail-closed, no silent SQLite fallback).
5. **Seed/bootstrap** — idempotent `sub0:bootstrap` + offline `sub0:validate` + `sub0:health` +
   `sub0:verify`.
6. **Live E2E** — run the full flow + 15/85/70 benchmark against a deployed project. **Blocked**
   without Sub0 credentials/project (see §9).
7. **Tests/gates** — contract, adapter, backend-mode, no-fallback tests + existing suite.
8. **Docs/evidence** — integration report, README/architecture/completeness, status endpoint.

## 7. Acceptance criteria

- Every model validates against the documented field-type/relationship rules (offline validator).
- Every ABI references only real models, accessors, and actionable modes.
- `BACKEND_MODE=sub0` never opens the SQLite application database (test-enforced).
- `BACKEND_MODE=sub0` fails closed when Sub0 config is absent (test-enforced).
- Sub0 error responses map to the stable RuleTwin error contract (test-enforced).
- The Sub0 client never logs secrets and only retries idempotent, keyed requests (test-enforced).
- Existing 31 app tests + 4 SDK tests + 15/85/70 benchmark still pass.
- When credentials exist, a Sub0-backed run reproduces `300 / 15 / 85 / 70`.

## 8. Rollback strategy

- The migration is additive: local-reference mode is unchanged and remains the default, so
  reverting is `BACKEND_MODE=local-reference` (or discarding the branch) with zero data steps.
- Sub0-side rollback uses the platform's blue-green instant rollback; the unique-index DDL is
  reversible with `DROP INDEX` via a direct DB client.
- No destructive change is made to the SQLite schema; `npm run migrate:down` is untouched.

## 9. Local-reference vs Sub0 mode (exact distinction)

| | `local-reference` (default) | `sub0` (production/hackathon) |
|---|---|---|
| Authoritative store | SQLite (`node:sqlite`, experimental) | Sub0 (PostgreSQL) via HTTPS ABIs |
| Selected by | `BACKEND_MODE=local-reference` | `BACKEND_MODE=sub0` |
| Startup w/o config | boots | **fails closed** (no SQLite fallback) |
| Opens SQLite? | yes | **never** for authoritative records |
| Labeled as Sub0? | never | yes, only when connected + verified |
| Purpose | dev, deterministic unit tests | real backend of record |

**Blocking external requirement for Phase 6:** a Sub0 account/project (the hackathon's LingoQL
signup + `$20` credit), the deployed project's API base URL, and a JWT signing key configured as a
Sub0 environment variable. Without these, live deployment and the live 15/85/70 verification cannot
be executed. Every other task in this plan is completed locally.
