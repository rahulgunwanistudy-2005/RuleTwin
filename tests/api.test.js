import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'ruletwin-api-'));
process.env.NODE_ENV = 'test';
process.env.DATABASE_PATH = path.join(tempDirectory, 'ruletwin.db');
process.env.SESSION_SECRET = 'test-session-secret-that-is-more-than-thirty-two-characters';
process.env.WEBHOOK_SECRET = 'test-webhook-secret-that-is-more-than-thirty-two-characters';
process.env.PUBLISHED_API_KEY = 'test-published-api-key-more-than-twenty-four';
process.env.SIMULATION_DELAY_MS = '0';
process.env.DEMO_FAULT_INJECTION = 'true';

const { db, server } = await import('../src/server.js');
let baseUrl;
let sessionToken;
let bootstrap;

const authHeaders = () => ({ authorization: `Bearer ${sessionToken}` });

async function json(pathname, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.auth !== false && sessionToken) headers.set('authorization', `Bearer ${sessionToken}`);
  if (options.body !== undefined && options.raw === undefined) headers.set('content-type', 'application/json');
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: options.method || 'GET',
    headers,
    body: options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const payload = await response.json();
  return { response, payload };
}

async function waitForCompletedRun(runId, realtimeToken) {
  const webSocketUrl = `${baseUrl.replace('http:', 'ws:')}/ws?runId=${encodeURIComponent(runId)}&token=${encodeURIComponent(realtimeToken)}`;
  await new Promise((resolve, reject) => {
    const socket = new WebSocket(webSocketUrl);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('Timed out waiting for simulation completion.'));
    }, 8_000);
    socket.addEventListener('message', (message) => {
      const event = JSON.parse(message.data);
      if (event.type === 'run.completed' || (event.type === 'run.snapshot' && event.run.status === 'completed')) {
        clearTimeout(timer);
        socket.close();
        resolve();
      }
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('WebSocket failed.'));
    });
  });
}

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const session = await json('/api/session', { method: 'POST', auth: false, body: {} });
  assert.equal(session.response.status, 201);
  sessionToken = session.payload.token;
  bootstrap = (await json('/api/bootstrap')).payload;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  db.close();
  fs.rmSync(tempDirectory, { recursive: true, force: true });
});

test('health and bootstrap expose exact golden benchmark', async () => {
  const health = await json('/api/health', { auth: false });
  assert.equal(health.response.status, 200);
  assert.equal(health.payload.status, 'healthy');
  assert.equal(bootstrap.benchmark.broken.eligible_count, 15);
  assert.equal(bootstrap.benchmark.fixed.eligible_count, 85);
  assert.equal(bootstrap.benchmark.decisionFlips, 70);
});

test('bootstrap requires a valid session token', async () => {
  const missing = await json('/api/bootstrap', { auth: false });
  assert.equal(missing.response.status, 401);
  assert.equal(missing.payload.error.code, 'INVALID_TOKEN');
});

test('protected routes reject missing or invalid session tokens', async () => {
  const missing = await json('/api/simulations', {
    method: 'POST',
    auth: false,
    body: {
      version: '1-broken',
      datasetId: 'dataset_demo_300',
      idempotencyKey: 'missing-auth-key',
    },
  });
  assert.equal(missing.response.status, 401);
  assert.equal(missing.payload.error.code, 'INVALID_TOKEN');

  const invalid = await json('/api/audit', {
    auth: false,
    headers: { authorization: 'Bearer invalid.token' },
  });
  assert.equal(invalid.response.status, 401);
});

test('malformed JSON and invalid applicant inputs return useful client errors', async () => {
  const malformed = await fetch(`${baseUrl}/api/compile`, {
    method: 'POST',
    headers: { ...authHeaders(), 'content-type': 'application/json' },
    body: '{invalid',
  });
  const malformedPayload = await malformed.json();
  assert.equal(malformed.status, 400);
  assert.equal(malformedPayload.error.code, 'INVALID_JSON');

  const invalidSimulation = await json('/api/simulations', {
    method: 'POST',
    body: { version: '1-broken', datasetId: 'dataset_demo_300', idempotencyKey: 'short' },
  });
  assert.equal(invalidSimulation.response.status, 422);
  assert.equal(invalidSimulation.payload.error.code, 'INVALID_FIELD_LENGTH');
});

test('CSV upload validates, snapshots, and deduplicates the seeded dataset', async () => {
  const csv = fs.readFileSync(new URL('../data/applicants.csv', import.meta.url), 'utf8');
  const first = await json('/api/datasets', {
    method: 'POST',
    raw: csv,
    headers: { 'content-type': 'text/csv', 'x-file-name': 'Applicants.csv' },
  });
  assert.equal(first.response.status, 200);
  assert.equal(first.payload.duplicate, true);
  assert.equal(first.payload.row_count, 300);

  const wrongType = await json('/api/datasets', {
    method: 'POST',
    raw: csv,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(wrongType.response.status, 415);
});

test('live queued simulation recovers a real transient fault with exact results', async () => {
  const creation = await json('/api/simulations', {
    method: 'POST',
    body: {
      version: '1-broken',
      datasetId: 'dataset_demo_300',
      idempotencyKey: `websocket-${Date.now()}`,
      injectFailure: true,
    },
  });
  assert.equal(creation.response.status, 202);
  await waitForCompletedRun(creation.payload.id, creation.payload.realtimeToken);

  const summary = await json(`/api/simulations/${creation.payload.id}`);
  assert.equal(summary.payload.status, 'completed');
  assert.equal(summary.payload.processed_rows, 300);
  assert.equal(summary.payload.eligible_count, 15);
  assert.equal(summary.payload.retry_count, 1);
  assert.equal(summary.payload.jobs.length, 4);
  assert.equal(summary.payload.jobs.every((job) => job.status === 'completed'), true);
  assert.equal(db.resultCount(creation.payload.id), 300);
});

test('WebSocket access requires a valid run-scoped token', async () => {
  const creation = await json('/api/simulations', {
    method: 'POST',
    body: {
      version: '2-fixed',
      datasetId: 'dataset_demo_300',
      idempotencyKey: `ws-auth-${Date.now()}`,
      injectFailure: false,
    },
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

test('simulation idempotency returns the original run and rejects conflicting reuse', async () => {
  const key = `idempotent-${Date.now()}`;
  const body = {
    version: '2-fixed',
    datasetId: 'dataset_demo_300',
    idempotencyKey: key,
    injectFailure: false,
  };
  const first = await json('/api/simulations', { method: 'POST', body });
  const duplicate = await json('/api/simulations', { method: 'POST', body });
  assert.equal(first.response.status, 202);
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.payload.id, first.payload.id);
  assert.equal(duplicate.payload.duplicate, true);

  const conflict = await json('/api/simulations', {
    method: 'POST',
    body: { ...body, version: '1-broken' },
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.payload.error.code, 'IDEMPOTENCY_KEY_CONFLICT');
  await waitForRunStatus(first.payload.id, 'completed');
});

test('publishing requires the current hash and enforces immutability in persistence', async () => {
  const wrongHash = await json('/api/publish', {
    method: 'POST',
    body: { version: '2-fixed', hash: 'wrong' },
  });
  assert.equal(wrongHash.response.status, 409);
  assert.equal(wrongHash.payload.error.code, 'POLICY_HASH_CONFLICT');

  const published = await json('/api/publish', {
    method: 'POST',
    body: { version: '2-fixed', hash: bootstrap.policies.fixed.hash },
  });
  assert.equal(published.response.status, 200);
  assert.equal(published.payload.status, 'published');

  const editRoute = await json('/api/published/2-fixed/edit', { method: 'POST', body: {} });
  assert.equal(editRoute.response.status, 403);
  assert.equal(editRoute.payload.error.code, 'PUBLISHED_VERSION_IMMUTABLE');

  assert.throws(
    () => db.saveDraft('org_demo', '2-fixed', bootstrap.policies.fixed, bootstrap.policies.fixed.hash, 1),
    /Published versions cannot be edited/,
  );
});

test('published API requires an API key and returns an explainable deterministic result', async () => {
  const applicant = sampleApplicant('API-001');
  const unauthorized = await json('/api/v1/evaluate/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    body: { applicant },
  });
  assert.equal(unauthorized.response.status, 401);

  const authorized = await json('/api/v1/evaluate/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${process.env.PUBLISHED_API_KEY}` },
    body: { applicant },
  });
  assert.equal(authorized.response.status, 200);
  assert.equal(authorized.payload.decision, 'eligible');
  assert.equal(authorized.payload.policyVersion, '2-fixed');
  assert.equal(typeof authorized.payload.traceHash, 'string');
});

test('timestamped HMAC webhook is atomic, idempotent, and payload-aware', async () => {
  const eventId = `evt-${Date.now()}`;
  const raw = JSON.stringify({ applicant: sampleApplicant('WEBHOOK-001') });
  const timestamp = String(Date.now());
  const signature = crypto
    .createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(`${timestamp}.${raw}`)
    .digest('hex');
  const headers = {
    'content-type': 'application/json',
    'x-event-id': eventId,
    'x-ruletwin-timestamp': timestamp,
    'x-ruletwin-signature': signature,
  };

  const first = await json('/api/v1/webhooks/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers,
    raw,
  });
  const duplicate = await json('/api/v1/webhooks/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers,
    raw,
  });
  assert.equal(first.response.status, 200);
  assert.equal(first.payload.duplicate, false);
  assert.equal(duplicate.payload.duplicate, true);
  assert.equal(first.payload.traceHash, duplicate.payload.traceHash);

  const changedRaw = JSON.stringify({ applicant: sampleApplicant('WEBHOOK-002') });
  const changedSignature = crypto
    .createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(`${timestamp}.${changedRaw}`)
    .digest('hex');
  const conflict = await json('/api/v1/webhooks/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers: { ...headers, 'x-ruletwin-signature': changedSignature },
    raw: changedRaw,
  });
  assert.equal(conflict.response.status, 409);
  assert.equal(conflict.payload.error.code, 'WEBHOOK_IDEMPOTENCY_CONFLICT');
});

test('expired and invalid webhook signatures are rejected before evaluation', async () => {
  const raw = JSON.stringify({ applicant: sampleApplicant('WEBHOOK-EXPIRED') });
  const expiredTimestamp = String(Date.now() - 600_000);
  const expiredSignature = crypto
    .createHmac('sha256', process.env.WEBHOOK_SECRET)
    .update(`${expiredTimestamp}.${raw}`)
    .digest('hex');
  const expired = await json('/api/v1/webhooks/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers: {
      'content-type': 'application/json',
      'x-event-id': 'expired-event',
      'x-ruletwin-timestamp': expiredTimestamp,
      'x-ruletwin-signature': expiredSignature,
    },
    raw,
  });
  assert.equal(expired.response.status, 401);
  assert.equal(expired.payload.error.code, 'WEBHOOK_TIMESTAMP_EXPIRED');

  const timestamp = String(Date.now());
  const invalid = await json('/api/v1/webhooks/west-africa-creator-launch-v2', {
    method: 'POST',
    auth: false,
    headers: {
      'content-type': 'application/json',
      'x-event-id': 'invalid-signature',
      'x-ruletwin-timestamp': timestamp,
      'x-ruletwin-signature': '00'.repeat(32),
    },
    raw,
  });
  assert.equal(invalid.response.status, 401);
  assert.equal(invalid.payload.error.code, 'INVALID_SIGNATURE');
});

test('missing static assets return 404 rather than the application shell', async () => {
  const response = await fetch(`${baseUrl}/missing-script.js`);
  assert.equal(response.status, 404);
  assert.match(await response.text(), /Not found/i);
});

async function waitForRunStatus(runId, status) {
  const deadline = Date.now() + 8_000;
  while (Date.now() < deadline) {
    const result = await json(`/api/simulations/${runId}`);
    if (result.payload.status === status) return result.payload;
    await new Promise((resolve) => setTimeout(resolve, 25));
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
