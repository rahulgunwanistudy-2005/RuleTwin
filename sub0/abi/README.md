# RuleTwin Sub0 ABIs

Each file is a Sub0 endpoint definition authored in the current documented Sub0 ABI syntax
(`protected`, `tokenize`, `rate_limit`, `webhook.verifications`, `payload_validation`,
`actionables[].sql_query`, `depends_on`, `cron_job`). Endpoints are reachable at
`POST https://api.<your-sub0-domain>/<resource>`.

| Resource | Purpose | AuthZ | Key invariant |
|---|---|---|---|
| `auth-issue-session` | Authenticate a member and mint a JWT with `id/org/role/membership_id` claims | public + bcrypt verify | Role/org come from the DB join, embedded into the signed token |
| `workspace-bootstrap` | Load org, programs, policy versions for the caller | protected | Every read filtered by `$PROTECTED.org` |
| `organization-ensure` | Idempotent org upsert (bootstrap) | protected | `ON CONFLICT (id)` |
| `program-ensure` | Idempotent program upsert (bootstrap) | protected | `ON CONFLICT (organization_id, slug)` |
| `policy-version-ensure` | Idempotent policy-version upsert (bootstrap) | protected | `ON CONFLICT (program_id, version)` |
| `policy-version-get` | Read a policy version by version or id | protected | Tenant-scoped |
| `policy-save-draft` | Optimistic draft save | protected | `UPDATE … WHERE status <> 'published' AND revision = expected` |
| `policy-publish` | Publish a validated version | protected, owner | `WHERE status <> 'published' AND content_hash = expected AND $PROTECTED.role = 'owner'` |
| `dataset-register` | Register a validated snapshot | protected | `ON CONFLICT (organization_id, checksum)` de-dupes; `(xmax = 0)` reports insert vs. existing |
| `simulation-create` | Idempotent run creation | protected | `ON CONFLICT (organization_id, idempotency_key) DO NOTHING`; action 2 reports `same_inputs` for the conflict-vs-reuse decision |
| `simulation-get` | Run status, shards, country aggregate | protected | Joins constrain `r.organization_id = $PROTECTED.org` (nested isolation) |
| `trace-get` | Applicant decision trace | protected | Tenant-scoped |
| `worker-claim-job` | Atomic shard claim | protected, service_worker | Single `UPDATE … WHERE id = (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)` prevents double processing |
| `worker-save-checkpoint` | Persist checkpoint + heartbeat | protected, service_worker | Only a `running` job in the worker's org |
| `worker-insert-result` | Insert-once result | protected, service_worker | `ON CONFLICT (run_id, applicant_key) DO NOTHING`; action 2 reports `trace_matches` so a divergent replay is a consistency error, not a silent overwrite |
| `worker-complete-job` | Mark shard completed/retrying/failed | protected, service_worker | Only a `running` job |
| `worker-aggregate-run` | Aggregate a fully-completed run | protected, service_worker | `WHERE NOT EXISTS (… job status <> 'completed')` |
| `evaluate-published` | Resolve immutable policy for a published endpoint | api-key hash | Requires active endpoint + active key; policy evaluation itself runs in the deterministic Node compiler |
| `webhook-ingest` | Dedup + persist webhook event identity | HMAC verifier | `ON CONFLICT (organization_id, provider, external_event_id)`; action 2 reports `payload_matches` (duplicate → original; changed payload → conflict) |
| `audit-append` | Append an audit event | protected | Append-only |
| `audit-list` | Read audit events | protected | Tenant-scoped |
| `reconcile-stale-jobs` | Cron requeue/fail of stale shards | cron (`0 */5 * * * *`) | Bounded by `attempts < 3` |

## Concurrency & idempotency strategy (documented, not simulated)

- **Uniqueness** is database-enforced by the indexes in `../migrations/001_unique_indexes.sql` and
  used through `INSERT … ON CONFLICT (…)`. Sub0 has no model-level unique syntax, so the index DDL
  is applied once with a direct DB client (Sub0 blocks DDL at the API layer).
- **Job claiming** is a single atomic `UPDATE … (SELECT … FOR UPDATE SKIP LOCKED LIMIT 1)`, so two
  workers can never claim the same shard.
- **Idempotency conflict vs. reuse**: the create/insert action does `ON CONFLICT DO NOTHING`; a
  second action reads the existing row and returns a boolean (`same_inputs` / `trace_matches` /
  `payload_matches`). Both adapters map a mismatch to the canonical, backend-neutral codes
  `IDEMPOTENCY_CONFLICT` (run idempotency key and divergent result replay) or `WEBHOOK_EVENT_CONFLICT`
  (changed webhook payload), and a match to the original result. The local-reference adapter
  normalizes its internal SQLite conflict codes to these same public codes, so an equivalent conflict
  yields an identical `409` + code + response shape in both modes (asserted by
  `tests/backend-parity.test.js`).
- **Deterministic evaluation stays in Node.** Sub0 stores and serves the immutable policy JSON and
  hashes; the policy compiler/evaluator (`src/policy-engine.js`) computes decisions. Sub0 is never
  asked to make an AI or non-deterministic decision.

## Error contract

The Node Sub0 adapter (`src/backend/sub0-errors.js`) maps Sub0/HTTP responses to the stable
RuleTwin error codes: `AUTH_REQUIRED`, `ACCESS_DENIED`, `VALIDATION_FAILED`, `REVISION_CONFLICT`,
`POLICY_HASH_CONFLICT`, `PUBLISHED_VERSION_IMMUTABLE`, `IDEMPOTENCY_CONFLICT`, `DATASET_MISMATCH`,
`RUN_NOT_COMPLETE`, `WEBHOOK_SIGNATURE_INVALID`, `WEBHOOK_REPLAY_EXPIRED`, `WEBHOOK_EVENT_CONFLICT`,
`NOT_FOUND`, `SUB0_UNAVAILABLE`. Raw Sub0/internal errors are never forwarded to browser clients.
