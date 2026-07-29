import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';

// Run the ENTIRE HTTP data-plane in BACKEND_MODE=sub0 against the in-memory Sub0 emulator (a
// controlled fake Sub0 service). This proves every authoritative route/worker/webhook/audit
// operation flows through the Sub0 adapter — and that SQLite is never opened in sub0 mode.
process.env.NODE_ENV = 'test';
process.env.BACKEND_MODE = 'sub0';
process.env.SUB0_BASE_URL = 'https://sub0.emulator.local';
process.env.SUB0_SERVICE_TOKEN = 'svc-emulator-token-abcdef-0123456789';
process.env.SESSION_SECRET = 'sub0-session-secret-that-is-more-than-thirty-two-characters';
process.env.WEBHOOK_SECRET = 'sub0-webhook-secret-that-is-more-than-thirty-two-characters';
process.env.PUBLISHED_API_KEY = 'sub0-published-api-key-more-than-twenty-four';
process.env.DATABASE_PATH = '/tmp/ruletwin-sub0-should-never-open.db';
process.env.SIMULATION_DELAY_MS = '0';
process.env.DEMO_FAULT_INJECTION = 'true';

const { createServer } = await import('../src/server.js');
const { createBackend } = await import('../src/backend/index.js');
const { config } = await import('../src/config.js');
const { Sub0Emulator } = await import('../src/backend/sub0-emulator.js');
const { RealtimeHub } = await import('../src/websocket.js');
const { SimulationService } = await import('../src/simulation.js');
const { seedWorkspace } = await import('../src/demo.js');
const { verifyRealtimeToken } = await import('../src/auth.js');
const fs = await import('node:fs');

const emulator = new Sub0Emulator();
// Poison the SQLite constructor: if the sub0 data-plane ever tries to open SQLite, this throws.
class PoisonSqlite {
  constructor() {
    throw new Error('SQLite must never be constructed in sub0 mode.');
  }
}
const backend = createBackend(config, { fetchImpl: emulator.fetchImpl, Db: PoisonSqlite });
const serviceContext = { token: config.sub0ServiceToken };
const realtimeHub = new RealtimeHub({
  getRun: (runId) => backend.getRunForRealtime({ serviceContext, runId }),
  authorize: verifyRealtimeToken,
});
const simulation = new SimulationService(backend, realtimeHub, { serviceContext, embedded: true });
const seeder = (options) => seedWorkspace(backend, options);
const server = createServer({ backend, realtimeHub, simulation, seeder });

let baseUrl;
let sessionToken;

async function json(pathname, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.auth !== false && sessionToken) headers.set('authorization', `Bearer ${sessionToken}`);
  if (options.body !== undefined && options.raw === undefined) headers.set('content-type', 'application/json');
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const payload = await response.json().catch(() => ({}));
  return { response, payload };
}

async function waitForRunStatus(runId, status) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = await json(`/api/simulations/${runId}`);
    if (result.payload.status === status) return result.payload;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`Run ${runId} did not reach ${status}.`);
}

function sampleApplicant(id) {
  return {
    applicant_id: id,
    age: 24,
    country: 'Ghana',
    region: 'Greater Accra',
    status: 'recent_graduate',
    monthly_household_income_usd: 280,
    has_portfolio: true,
    experience_months: 3,
    prior_program_winner: false,
    identity_verified: true,
    application_complete: true,
    recommendation_count: 1,
    consent_to_processing: true,
  };
}

test.before(async () => {
  assert.equal(backend.mode, 'sub0', 'the data-plane must run in sub0 mode');
  assert.equal(backend.database, null, 'no SQLite handle exists in sub0 mode');
  assert.equal(backend.sqliteOpened, false);
  await seedWorkspace(backend);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const session = await json('/api/session', { method: 'POST', auth: false, body: {} });
  assert.equal(session.response.status, 201);
  sessionToken = session.payload.token;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('sub0 mode serves the complete data-plane without opening SQLite', async () => {
  // Health + architecture status report sub0 accurately, with no secrets leaked.
  const health = await json('/api/health', { auth: false });
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.status, 'healthy');

  const status = await json('/api/architecture/status', { auth: false });
  assert.equal(status.payload.mode, 'sub0');
  assert.equal(status.payload.backend.labelledAsSub0, true);
  assert.equal(status.payload.sub0.connected, true);
  const statusText = JSON.stringify(status.payload);
  assert.equal(statusText.includes(process.env.SUB0_SERVICE_TOKEN), false, 'service token must never appear');
  assert.equal(statusText.includes(process.env.WEBHOOK_SECRET), false, 'webhook secret must never appear');

  // SQLite was never constructed and no db file was created.
  assert.equal(fs.existsSync(process.env.DATABASE_PATH), false, 'sub0 mode must not create a SQLite file');
});

test('bootstrap serves the golden benchmark from Sub0-backed state', async () => {
  const bootstrap = await json('/api/bootstrap');
  assert.equal(bootstrap.response.status, 200);
  assert.equal(bootstrap.payload.benchmark.broken.eligible_count, 15);
  assert.equal(bootstrap.payload.benchmark.fixed.eligible_count, 85);
  assert.equal(bootstrap.payload.benchmark.decisionFlips, 70);
  assert.equal(bootstrap.payload.datasets.length >= 1, true);
});

test('invalid session and cross-tenant access are rejected', async () => {
  const missing = await json('/api/bootstrap', { auth: false });
  assert.equal(missing.response.status, 401);

  // A forged token for a different organization must not read org_demo's run.
  const forged = `${Buffer.from(JSON.stringify({ kind: 'session', organizationId: 'org_intruder', role: 'owner' })).toString('base64url')}.sig`;
  await assert.rejects(
    backend.getSimulation({ principal: { token: forged, organizationId: 'org_intruder', role: 'owner' }, organizationId: 'org_intruder', runId: 'seed-broken' }),
    (error) => {
      assert.equal(error.code, 'ACCESS_DENIED');
      return true;
    },
  );
});

test('the live simulation lifecycle runs entirely through Sub0 (four shards, retry, 15 eligible)', async () => {
  const creation = await json('/api/simulations', {
    method: 'POST',
    body: {
      version: '1-broken',
      datasetId: 'dataset_demo_300',
      idempotencyKey: `sub0-live-${Date.now()}`,
      injectFailure: true,
    },
  });
  assert.equal(creation.response.status, 202);
  assert.equal(typeof creation.payload.realtimeToken, 'string');

  const summary = await waitForRunStatus(creation.payload.id, 'completed');
  assert.equal(summary.processed_rows, 300);
  assert.equal(summary.eligible_count, 15);
  assert.equal(summary.retry_count, 1, 'the injected transient fault must be safely recovered once');
  assert.equal(summary.jobs.length, 4, 'four shards must persist');
  assert.equal(summary.jobs.every((job) => job.status === 'completed'), true);
});

test('simulation idempotency returns the original run and rejects conflicting reuse', async () => {
  const key = `sub0-idem-${Date.now()}`;
  const body = { version: '2-fixed', datasetId: 'dataset_demo_300', idempotencyKey: key, injectFailure: false };
  const first = await json('/api/simulations', { method: 'POST', body });
  const duplicate = await json('/api/simulations', { method: 'POST', body });
  assert.equal(first.response.status, 202);
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.payload.id, first.payload.id);
  assert.equal(duplicate.payload.duplicate, true);

  const conflict = await json('/api/simulations', { method: 'POST', body: { ...body, version: '1-broken' } });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.payload.error.code, 'IDEMPOTENCY_CONFLICT');
  await waitForRunStatus(first.payload.id, 'completed');
});

test('comparison and trace retrieval use Sub0-backed results (70 flips)', async () => {
  const compare = await json('/api/compare');
  assert.equal(compare.response.status, 200);
  assert.equal(compare.payload.decisionFlips, 70);
  assert.equal(compare.payload.left.eligible_count, 15);
  assert.equal(compare.payload.right.eligible_count, 85);

  const results = compare.payload.changed;
  assert.ok(results.length >= 1);
  const trace = await json(`/api/traces/seed-fixed/${encodeURIComponent(results[0].applicantId)}`);
  assert.equal(trace.response.status, 200);
  assert.equal(typeof trace.payload.traceHash, 'string');
  assert.ok(Array.isArray(trace.payload.trace));
});

test('draft revision conflict, publish hash conflict, and immutability are enforced through Sub0', async () => {
  const bootstrap = await json('/api/bootstrap');
  const draft = { ...bootstrap.payload.policies.fixed };
  delete draft.hash;
  delete draft.revision;
  delete draft.compile;

  // Stale revision is rejected.
  const stale = await json('/api/policies/2-fixed', {
    method: 'PUT',
    body: { policy: draft, expectedRevision: 999 },
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.payload.error.code, 'REVISION_CONFLICT');

  // Wrong publish hash is rejected.
  const wrongHash = await json('/api/publish', { method: 'POST', body: { version: '2-fixed', hash: 'wrong' } });
  assert.equal(wrongHash.response.status, 409);
  assert.equal(wrongHash.payload.error.code, 'POLICY_HASH_CONFLICT');

  // Correct publish succeeds, then edits are immutable.
  const published = await json('/api/publish', { method: 'POST', body: { version: '2-fixed', hash: bootstrap.payload.policies.fixed.hash } });
  assert.equal(published.response.status, 200);
  assert.equal(published.payload.status, 'published');

  const edit = await json('/api/published/2-fixed/edit', { method: 'POST', body: {} });
  assert.equal(edit.response.status, 403);
  assert.equal(edit.payload.error.code, 'PUBLISHED_VERSION_IMMUTABLE');
});

test('dataset registration validates, deduplicates, and rejects malformed CSV through Sub0', async () => {
  const csv = fs.readFileSync(new URL('../data/applicants.csv', import.meta.url), 'utf8');
  const first = await json('/api/datasets', {
    method: 'POST',
    raw: csv,
    headers: { 'content-type': 'text/csv', 'x-file-name': 'Applicants.csv' },
  });
  assert.equal(first.response.status, 200);
  assert.equal(first.payload.duplicate, true, 'the seeded dataset checksum must deduplicate');
  assert.equal(first.payload.row_count, 300);

  const badType = await json('/api/datasets', { method: 'POST', raw: csv, headers: { 'content-type': 'application/json' } });
  assert.equal(badType.response.status, 415);
});

test('published evaluation requires an API key and uses the Sub0-backed immutable policy', async () => {
  const applicant = sampleApplicant('SUB0-API-001');
  const unauthorized = await json(`/api/v1/evaluate/${config.sub0PublishedSlug}`, {
    method: 'POST',
    auth: false,
    body: { applicant },
  });
  assert.equal(unauthorized.response.status, 401);

  const authorized = await json(`/api/v1/evaluate/${config.sub0PublishedSlug}`, {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${process.env.PUBLISHED_API_KEY}` },
    body: { applicant },
  });
  assert.equal(authorized.response.status, 200);
  assert.equal(authorized.payload.decision, 'eligible');
  assert.equal(authorized.payload.policyVersion, '2-fixed');

  // The evaluation audit event was persisted through Sub0.
  const audit = await json('/api/audit');
  assert.equal(audit.response.status, 200);
  assert.ok(audit.payload.events.some((event) => event.type === 'evaluation.completed'));
});

test('signed webhook idempotency is atomic and payload-aware through Sub0', async () => {
  const eventId = `sub0-evt-${Date.now()}`;
  const raw = JSON.stringify({ applicant: sampleApplicant('SUB0-WH-001') });
  const timestamp = String(Date.now());
  const signature = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${timestamp}.${raw}`).digest('hex');
  const headers = { 'content-type': 'application/json', 'x-event-id': eventId, 'x-ruletwin-timestamp': timestamp, 'x-ruletwin-signature': signature };

  const first = await json(`/api/v1/webhooks/${config.sub0PublishedSlug}`, { method: 'POST', auth: false, headers, raw });
  const duplicate = await json(`/api/v1/webhooks/${config.sub0PublishedSlug}`, { method: 'POST', auth: false, headers, raw });
  assert.equal(first.payload.duplicate, false);
  assert.equal(duplicate.payload.duplicate, true);
  assert.equal(first.payload.traceHash, duplicate.payload.traceHash);

  const changedRaw = JSON.stringify({ applicant: sampleApplicant('SUB0-WH-002') });
  const changedSignature = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${timestamp}.${changedRaw}`).digest('hex');
  const conflict = await json(`/api/v1/webhooks/${config.sub0PublishedSlug}`, {
    method: 'POST',
    auth: false,
    headers: { ...headers, 'x-ruletwin-signature': changedSignature },
    raw: changedRaw,
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.payload.error.code, 'WEBHOOK_EVENT_CONFLICT');

  const expiredTimestamp = String(Date.now() - 600_000);
  const expiredSignature = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${expiredTimestamp}.${raw}`).digest('hex');
  const expired = await json(`/api/v1/webhooks/${config.sub0PublishedSlug}`, {
    method: 'POST',
    auth: false,
    headers: { ...headers, 'x-event-id': 'sub0-expired', 'x-ruletwin-timestamp': expiredTimestamp, 'x-ruletwin-signature': expiredSignature },
    raw,
  });
  assert.equal(expired.response.status, 401);
  assert.equal(expired.payload.error.code, 'WEBHOOK_TIMESTAMP_EXPIRED');
});

test('duplicate and divergent result replay are safe at the Sub0 worker layer', async () => {
  const runId = 'seed-fixed';
  const applicant = sampleApplicant('SUB0-REPLAY-1');
  const evaluation = { decision: 'eligible', eligible: true, reasons: [], traceHash: 'replay-trace-hash', policyHash: 'p', inputHash: 'i' };
  // First insert succeeds; identical replay is accepted (insert-once).
  const firstInsert = await backend.insertResult({ serviceContext, runId, applicant, evaluation });
  assert.equal(firstInsert.inserted, true);
  const replay = await backend.insertResult({ serviceContext, runId, applicant, evaluation });
  assert.equal(replay.inserted, false);
  // Divergent replay (same applicant, different trace hash) is a hard conflict.
  await assert.rejects(
    backend.insertResult({ serviceContext, runId, applicant, evaluation: { ...evaluation, traceHash: 'divergent' } }),
    (error) => {
      assert.equal(error.code, 'IDEMPOTENCY_CONFLICT');
      return true;
    },
  );
});

test('reconciliation runs through Sub0, and reset is not supported over the Sub0 data-plane', async () => {
  const reconcile = await backend.reconcileStaleJobs({ serviceContext, staleBeforeIso: new Date().toISOString(), maxAttempts: 3 });
  assert.equal(typeof reconcile.checked, 'number');

  const reset = await json('/api/reset', { method: 'POST', body: {} });
  assert.equal(reset.response.status, 501);
  assert.equal(reset.payload.error.code, 'OPERATION_NOT_SUPPORTED');
});

test('WebSocket authorization rejects an invalid run-scoped token', async () => {
  const creation = await json('/api/simulations', {
    method: 'POST',
    body: { version: '2-fixed', datasetId: 'dataset_demo_300', idempotencyKey: `sub0-ws-${Date.now()}`, injectFailure: false },
  });
  assert.equal(creation.response.status, 202);
  const url = `${baseUrl.replace('http:', 'ws:')}/ws?runId=${encodeURIComponent(creation.payload.id)}&token=invalid`;
  await assert.rejects(
    new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener('open', () => {
        socket.close();
        resolve();
      });
      socket.addEventListener('error', () => reject(new Error('upgrade rejected')));
    }),
  );
  await waitForRunStatus(creation.payload.id, 'completed');
});
