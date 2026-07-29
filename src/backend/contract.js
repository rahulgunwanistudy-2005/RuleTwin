// The backend contract: the complete set of domain-level operations every adapter implements.
// The rest of the application (HTTP routes, worker, realtime, scripts) depends ONLY on these
// method names and their documented input/output shapes — never on raw Sub0 request/response
// syntax and never on raw SQLite table syntax.
//
// Adapters:
//   - local-reference-adapter.js  (SQLite; dev + deterministic unit tests only)
//   - sub0-adapter.js             (authoritative Sub0 backend for production/hackathon)
//   - sub0-emulator.js            (in-memory Sub0 stand-in used by the sub0 data-plane tests)
//
// Every method is async so both adapters share one signature (Sub0 is HTTP; SQLite is
// sync-wrapped). Each method below documents its principal/service context, whether it is
// read-only or mutating, its idempotency behavior, and the stable errors it may raise.
//
//   principal    { token?, sub?, organizationId, role, correlationId }  — a signed browser session
//   serviceCtx   { token?, correlationId }                              — the trusted worker/service
//
// Security assumption shared by every method: the organization used for authorization is derived
// from the verified principal/service context, never from a client-supplied organization id.

export const BACKEND_CONTRACT_METHODS = Object.freeze([
  // — introspection —
  'describe', //            () -> descriptor                              read-only
  'health', //              () -> { reachable, ... }                      read-only

  // — tenancy / seed (idempotent) —
  'ensureOrganization', //  ({ id, name, slug }) -> row                   mutating, idempotent
  'ensureProgram', //       ({ id, slug, name }) -> row                   mutating, idempotent
  'upsertPolicyVersion', // ({ organizationId, version, status, contentHash, policy }) -> row  idempotent

  // — workspace bootstrap —
  'getWorkspaceBootstrap', // ({ principal }) -> { policies, datasets, runs, published, audit }  read-only

  // — policies —
  'getPolicyVersion', //    ({ principal, organizationId, version }) -> record|null             read-only
  'listPolicyVersions', //  ({ principal, organizationId }) -> record[]                          read-only
  'savePolicyDraft', //     ({ principal, organizationId, version, policy, contentHash, expectedRevision }) -> record  mutating; REVISION_CONFLICT / PUBLISHED_VERSION_IMMUTABLE
  'publishPolicy', //       ({ principal, organizationId, version, expectedHash }) -> record      mutating; POLICY_HASH_CONFLICT; published rows immutable

  // — datasets —
  'registerDataset', //     ({ principal, organizationId, name, rows, checksum, storageUrl }) -> { id, checksum, rowCount, duplicate }  mutating, idempotent by (org, checksum)
  'getDataset', //          ({ principal, organizationId, datasetId }) -> metadata|null           read-only
  'getDatasetSnapshot', //  ({ serviceContext, organizationId, datasetId }) -> { rows }           read-only (validated applicant snapshot)
  'listDatasets', //        ({ principal, organizationId }) -> metadata[]                          read-only

  // — simulations —
  'createSimulation', //    ({ principal, organizationId, idempotencyKey, version, datasetId, totalRows, injectFailure }) -> { id, status, duplicate }  mutating; IDEMPOTENCY_CONFLICT
  'getSimulation', //       ({ principal, organizationId, runId }) -> summary|null                 read-only
  'getSimulationResults', //({ principal, organizationId, runId }) -> result[]                     read-only
  'getDecisionTrace', //    ({ principal, organizationId, runId, applicantId }) -> trace|null       read-only
  'getActiveRunCount', //   ({ principal, organizationId }) -> number                              read-only
  'getRunForRealtime', //   ({ serviceContext, runId }) -> { id, organization_id, status }|null    read-only (cross-org, service scope)

  // — worker durable state (service context) —
  'claimJob', //            ({ serviceContext }) -> job|null                                       mutating (atomic claim)
  'getRunExecutionContext', // ({ serviceContext, organizationId, runId, version, datasetId }) -> { policy, rows }  read-only
  'saveCheckpoint', //      ({ serviceContext, runId, jobId, checkpoint }) -> { processed, eligible }  mutating; updates run counters
  'insertResult', //        ({ serviceContext, runId, applicant, evaluation }) -> { inserted }      mutating, insert-once; IDEMPOTENCY_CONFLICT on divergent replay
  'completeJob', //         ({ serviceContext, runId, jobId, patch }) -> job                        mutating; patch.status in completed|retrying|failed
  'aggregateRun', //        ({ serviceContext, runId, organizationId }) -> { status, processed, eligible }  mutating, idempotent
  'reconcileStaleJobs', //  ({ serviceContext, staleBeforeIso, maxAttempts }) -> { checked, requeued, failed }  mutating

  // — published evaluation / webhooks / audit —
  'resolvePublishedPolicy', // ({ organizationId, version, endpointSlug, apiKeyHash }) -> record    read-only; AUTH_REQUIRED / POLICY_NOT_PUBLISHED
  'recordEvaluation', //    ({ principal, organizationId, evaluation, source }) -> { recorded }      mutating (audit + optional trace)
  'recordWebhookEvent', //  ({ organizationId, provider, eventId, payloadHash, evaluation }) -> { duplicate, evaluation }  mutating, atomic; WEBHOOK_EVENT_CONFLICT
  'appendAudit', //         ({ organizationId, actorId, correlationId, action, resourceType, resourceId, metadata }) -> { appended }  mutating, append-only
  'listAudit', //           ({ principal, organizationId, limit }) -> event[]                        read-only, tenant-scoped

  // — demo reset —
  'resetDemo', //           ({ principal, organizationId, actorId, correlationId }) -> { status }    mutating; OPERATION_NOT_SUPPORTED if the backend has no authorized reset
]);

// Throws if an adapter is missing a contract method. Used by the factory and tests so a broken
// adapter fails fast rather than silently.
export function assertImplementsContract(adapter, label) {
  const missing = BACKEND_CONTRACT_METHODS.filter((name) => typeof adapter[name] !== 'function');
  if (missing.length > 0) {
    throw new Error(`${label} adapter is missing contract methods: ${missing.join(', ')}`);
  }
  return adapter;
}
