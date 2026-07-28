// The backend contract: domain-level operations every adapter implements. The rest of the
// application depends on these method names, never on raw Sub0 request/response shapes.
//
// Adapters:
//   - local-reference-adapter.js  (SQLite; dev + deterministic unit tests only)
//   - sub0-adapter.js             (authoritative Sub0 backend for production/hackathon)
//
// Methods are async so both adapters share one signature (Sub0 is HTTP; SQLite is sync-wrapped).

export const BACKEND_CONTRACT_METHODS = Object.freeze([
  // introspection
  'describe',
  'health',
  // tenancy / bootstrap
  'ensureOrganization',
  'ensureProgram',
  'upsertPolicyVersion',
  'getPolicyVersion',
  'registerDataset',
  // simulation lifecycle
  'createSimulation',
  'getSimulation',
  // worker durable state
  'claimJob',
  'saveCheckpoint',
  'insertResult',
  'completeJob',
  'aggregateRun',
  // published evaluation + webhooks + audit
  'resolvePublishedPolicy',
  'recordWebhookEvent',
  'appendAudit',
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
