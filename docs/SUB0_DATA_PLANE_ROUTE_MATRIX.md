# Sub0 data-plane route matrix

Authoritative inventory of every RuleTwin HTTP route, worker action, and background
operation, its persistence dependency **before** this session, and the domain backend
method / Sub0 ABI / local adapter method it routes through **after** the Session 2
data-plane migration.

Legend for **Migrated**: ✅ routes through `backend.<method>` (adapter-independent); the
route handler no longer references `DB` / SQLite directly.

## HTTP routes

| Route | Handler (server.js) | Old persistence dependency | Backend method | Sub0 ABI | Local adapter method | Migrated | Tests |
|---|---|---|---|---|---|---|---|
| `GET /api/health` | `routeApi` | `database.health()` | `health()` | `GET /` reachability probe | `LocalReferenceAdapter.health` | ✅ | api, data-plane |
| `POST /api/session` | `routeApi` | none (BFF signs JWT) | `issueDemoSession()` (BFF) | n/a (trusted Node signer) | n/a | ✅ | api, data-plane |
| `GET /api/bootstrap` | `bootstrapPayload` | `database.summary/getPolicy/listDatasets/listPolicies/audits` | `getWorkspaceBootstrap(ctx)` | `workspace-bootstrap` (+ derived reads) | `LocalReferenceAdapter.getWorkspaceBootstrap` | ✅ | api, data-plane |
| `POST /api/compile` | `routeApi` | none (Node compiler) | `getPolicyVersion` (optional ctx) + `appendAudit` | `policy-version-get`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/datasets` | `routeApi` | `database.saveDataset`, `database.audit` | `registerDataset`, `appendAudit` (+ dataset storage) | `dataset-register`, `audit-append` | `registerDataset`, `appendAudit` | ✅ | api, data-plane |
| `POST /api/simulations` | `simulation.start` | `db.runByKey/getPolicy/getDataset/createRun/audit` | `getPolicyVersion`, `getDataset`, `createSimulation`, `appendAudit` | `policy-version-get`, `dataset-get`, `simulation-create`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `GET /api/simulations/:runId` | `routeApi` | `database.summary` | `getSimulation` | `simulation-get` | `getSimulation` | ✅ | api, data-plane |
| `GET /api/compare` | `routeApi` | `database.summary`, `database.results` | `getSimulation` ×2, `getSimulationResults` ×2 (compare in Node) | `simulation-get`, `simulation-results` | local counterparts | ✅ | api, data-plane |
| `GET /api/traces/:runId/:applicantId` | `routeApi` | `database.trace` | `getDecisionTrace` | `trace-get` | `getDecisionTrace` | ✅ | api, data-plane |
| `PUT /api/policies/:version` | `routeApi` | `database.saveDraft`, `database.audit` | `savePolicyDraft`, `appendAudit` | `policy-save-draft`, `audit-append` | `savePolicyDraft`, `appendAudit` | ✅ | api, data-plane |
| `POST /api/publish` | `routeApi` | `database.getPolicy/publishPolicy/audit` | `getPolicyVersion`, `publishPolicy`, `appendAudit` | `policy-version-get`, `policy-publish`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/published/2-fixed/edit` | `routeApi` | `database.getPolicy`, `database.audit` | `getPolicyVersion`, `appendAudit` | `policy-version-get`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/v1/evaluate/:slug` | `evaluatePublished` | `database.getPolicy`, `database.audit` | `resolvePublishedPolicy`, `recordEvaluation`→`appendAudit` | `evaluate-published`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/demo/evaluate` | `evaluatePublished` | `database.getPolicy`, `database.audit` | `resolvePublishedPolicy`, `appendAudit` | `evaluate-published`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/v1/webhooks/:slug` | `processWebhook` | `database.saveWebhook`, `database.getPolicy`, `database.audit` | `resolvePublishedPolicy`, `recordWebhookEvent`, `appendAudit` | `evaluate-published`, `webhook-ingest`, `audit-append` | local counterparts | ✅ | api, data-plane |
| `POST /api/demo/webhook-replay` | `processWebhook` ×2 | same as webhook | same as webhook | same as webhook | same as webhook | ✅ | api, data-plane |
| `GET /api/audit` | `routeApi` | `database.audits` | `listAudit` | `audit-list` | `listAudit` | ✅ | api, data-plane |
| `GET /api/architecture/status` | `architectureStatus` | `database.health()` | `describe()`, `health()` | reachability probe | `describe`, `health` | ✅ | api, data-plane |
| `POST /api/reset` | `seed(database)` | `db.activeRunCount`, `db.resetDemo`, seed | `getActiveRunCount`, `resetDemo` | `demo-reset` (or `OPERATION_NOT_SUPPORTED`) | `getActiveRunCount`, `resetDemo` | ✅ | api, data-plane |
| `WS /ws` | `RealtimeHub.upgrade` | `database.runByIdAnyOrganization` | `getRunForRealtime` | `simulation-get` (service token) | `getRunForRealtime` | ✅ | api, data-plane |

## Worker / background operations

| Operation | Location | Old dependency | Backend method | Sub0 ABI | Local adapter method | Migrated | Tests |
|---|---|---|---|---|---|---|---|
| Claim next job | `SimulationService.processUntilIdle` | `db.nextQueuedJob` | `claimJob(serviceCtx)` | `worker-claim-job` | `claimJob` | ✅ | api, data-plane |
| Run execution context | `SimulationService.processJob` | `db.getPolicy/getDataset` | `getRunExecutionContext(serviceCtx, runId)` | `policy-version-get` + `dataset-snapshot` | `getRunExecutionContext` | ✅ | data-plane |
| Save checkpoint | `SimulationService.processJob` | `db.updateJob` | `saveCheckpoint` | `worker-save-checkpoint` | `saveCheckpoint` | ✅ | api, data-plane |
| Insert result (insert-once) | `SimulationService.processJob` | `db.insertResultOnce` | `insertResult` | `worker-insert-result` | `insertResult` | ✅ | api, data-plane |
| Save decision trace | folded into result | inline `results.trace` | `insertResult` (trace embedded) | `worker-insert-result` | `insertResult` | ✅ | api, data-plane |
| Complete / retry / fail job | `SimulationService` | `db.updateJob/updateRun` | `completeJob` | `worker-complete-job` | `completeJob` | ✅ | api, data-plane |
| Aggregate run | `SimulationService.aggregateIfComplete` | `db.results/updateRun` | `aggregateRun` | `worker-aggregate-run` | `aggregateRun` | ✅ | api, data-plane |
| Reconcile stale jobs | `scripts/reconcile.js` | `db.reconcileStaleJobs` | `reconcileStaleJobs(serviceCtx)` | `reconcile-stale-jobs` | `reconcileStaleJobs` | ✅ | data-plane |
| Seed / bootstrap workspace | `src/demo.js` seed | direct `db.*` | `ensureOrganization/ensureProgram/upsertPolicyVersion/registerDataset` | `organization-ensure`, `program-ensure`, `policy-version-ensure`, `dataset-register` | local counterparts | ✅ | api, data-plane |

## Phase 0 finding — direct SQLite references in route/worker code (before migration)

Every one of these was in the route/worker layer and is removed by the migration
(moved behind the local-reference adapter, which is the only production module allowed
to import SQLite):

- `src/server.js`: `const database = backend.database;` and ~30 `database.*` calls across
  every route (health, bootstrap, datasets, simulations, compare, traces, policies,
  publish, evaluate, webhook, audit, reset) — **all rerouted through `backend.<method>`**.
- `src/server.js`: `import { datasetChecksum } from './database.js'` — retained (a pure
  hashing helper, no SQLite), used only for checksum computation.
- `src/simulation.js`: `SimulationService` used ~12 sync `db.*` methods — **rewritten to
  call the async backend contract**; the local-reference adapter wraps SQLite.
- `services/worker.js`: constructed the worker over `backend.database` (SQLite handle) —
  **rewritten to construct the worker over `backend` (the contract)**; fails closed in
  sub0 mode without a service token.
- `src/demo.js`: seed wrote directly to `db` — **rewritten to seed through the contract**
  so the same seed path works against the Sub0 emulator.

After migration, `grep -RнE "new DB|node:sqlite|DatabaseSync"` in production route/worker
code returns matches **only** inside `src/database.js` and
`src/backend/local-reference-adapter.js` (see Phase 7 static-isolation evidence).
</content>
</invoke>
