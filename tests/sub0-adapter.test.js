import assert from 'node:assert/strict';
import test from 'node:test';
import { Sub0Adapter } from '../src/backend/sub0-adapter.js';
import { Sub0Client, redact } from '../src/backend/sub0-client.js';
import { mapSub0Response, mapSub0Transport, RULETWIN_ERROR_CODES } from '../src/backend/sub0-errors.js';

function stubFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return handler(url, options, calls.length);
  };
  return { fetchImpl, calls };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

test('client posts to {baseUrl}/{resource} with bearer token and correlation id', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse(200, [{ id: 'x' }]));
  const client = new Sub0Client({ baseUrl: 'https://api.example.test/', serviceToken: 'svc', fetchImpl });
  await client.call('workspace-bootstrap', { a: 1 }, { correlationId: 'corr-1' });
  assert.equal(calls[0].url, 'https://api.example.test/workspace-bootstrap');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.authorization, 'Bearer svc');
  assert.equal(calls[0].options.headers['x-correlation-id'], 'corr-1');
  assert.equal(calls[0].options.body, JSON.stringify({ a: 1 }));
});

test('client maps HTTP errors to stable RuleTwin errors and does not retry non-idempotent calls', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse(403, { message: 'nope' }));
  const client = new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl, maxRetries: 3 });
  await assert.rejects(client.call('policy-publish', {}), (error) => {
    assert.equal(error.code, 'ACCESS_DENIED');
    assert.equal(error.status, 403);
    return true;
  });
  assert.equal(calls.length, 1);
});

test('client retries idempotent calls on 5xx up to the bound, then fails as SUB0_UNAVAILABLE', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse(503, { message: 'down' }));
  const client = new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl, maxRetries: 2 });
  await assert.rejects(client.call('simulation-get', {}, { idempotent: true }), (error) => {
    assert.equal(error.code, 'SUB0_UNAVAILABLE');
    return true;
  });
  assert.equal(calls.length, 3); // initial + 2 retries
});

test('client maps a transport/timeout failure to SUB0_UNAVAILABLE', async () => {
  const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
  const { fetchImpl } = stubFetch(() => {
    throw abort;
  });
  const client = new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl });
  await assert.rejects(client.call('workspace-bootstrap', {}), (error) => {
    assert.equal(error.code, 'SUB0_UNAVAILABLE');
    assert.equal(error.details.reason, 'timeout');
    return true;
  });
});

test('redact removes secret-bearing keys deeply', () => {
  const cleaned = redact({ token: 'abc', nested: { password: 'p', keep: 1 }, list: [{ api_key: 'k' }] });
  assert.equal(cleaned.token, '[redacted]');
  assert.equal(cleaned.nested.password, '[redacted]');
  assert.equal(cleaned.nested.keep, 1);
  assert.equal(cleaned.list[0].api_key, '[redacted]');
});

test('error map covers the full stable code set and 5xx becomes SUB0_UNAVAILABLE', () => {
  assert.equal(mapSub0Response(500, '').code, 'SUB0_UNAVAILABLE');
  assert.equal(mapSub0Response(404, '').code, 'NOT_FOUND');
  assert.equal(mapSub0Response(409, 'content_hash mismatch').code, 'POLICY_HASH_CONFLICT');
  assert.equal(mapSub0Response(409, 'stale revision').code, 'REVISION_CONFLICT');
  assert.equal(mapSub0Transport(new Error('x')).code, 'SUB0_UNAVAILABLE');
  assert.ok(RULETWIN_ERROR_CODES.includes('WEBHOOK_EVENT_CONFLICT'));
});

test('adapter turns a same-key/different-input run into IDEMPOTENCY_CONFLICT', async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse(200, [{ id: 'run_1', status: 'queued', same_inputs: false }]));
  const adapter = new Sub0Adapter(new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl }));
  await assert.rejects(
    adapter.createSimulation({ idempotencyKey: 'k', version: '1', datasetId: 'd', totalRows: 1 }),
    (error) => {
      assert.equal(error.code, 'IDEMPOTENCY_CONFLICT');
      return true;
    },
  );
});

test('adapter treats a divergent result replay as a consistency conflict', async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse(200, [{ trace_hash: 'other', trace_matches: false }]));
  const adapter = new Sub0Adapter(new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl }));
  await assert.rejects(
    adapter.insertResult({
      runId: 'r',
      applicant: { applicant_id: 'a-1', country: 'Ghana' },
      evaluation: { decision: 'eligible', eligible: true, reasons: [], traceHash: 'mine' },
    }),
    (error) => {
      assert.equal(error.code, 'IDEMPOTENCY_CONFLICT');
      return true;
    },
  );
});

test('adapter maps a changed webhook payload to WEBHOOK_EVENT_CONFLICT', async () => {
  const { fetchImpl } = stubFetch(() => jsonResponse(200, [{ status: 'duplicate', payload_matches: false }]));
  const adapter = new Sub0Adapter(new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl }));
  await assert.rejects(
    adapter.recordWebhookEvent({ organizationId: 'o', provider: 'p', eventId: 'e', payloadHash: 'h' }),
    (error) => {
      assert.equal(error.code, 'WEBHOOK_EVENT_CONFLICT');
      return true;
    },
  );
});

test('adapter does not send principal tokens inside request bodies', async () => {
  const { fetchImpl, calls } = stubFetch(() => jsonResponse(200, [{ id: 'org_demo', created: true }]));
  const adapter = new Sub0Adapter(new Sub0Client({ baseUrl: 'https://api.example.test', fetchImpl }));
  await adapter.ensureOrganization({ principal: { token: 'secret-token' }, id: 'org_demo', name: 'n', slug: 's' });
  assert.equal(calls[0].options.body.includes('secret-token'), false);
  assert.equal(calls[0].options.headers.authorization, 'Bearer secret-token');
});
