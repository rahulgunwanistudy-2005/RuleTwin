import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  createDemoSession,
  createRealtimeToken,
  demoOrganizationId,
  requireApiKey,
  requireSession,
  verifyRealtimeToken,
} from './auth.js';
import { createBackend } from './backend/index.js';
import { config } from './config.js';
import { parseCsv } from './csv.js';
import { datasetChecksum } from './database.js';
import { applicants, broken, demoDatasetId, fixed, root, seed } from './demo.js';
import { HttpError, invariant } from './errors.js';
import { log } from './logger.js';
import { compare, compilePolicy, evaluatePolicy, policyHash } from './policy-engine.js';
import { RateLimiter } from './rate-limit.js';
import { SimulationService } from './simulation.js';
import { hash, hmac, now, safeHex, uid } from './utils.js';
import {
  validateApplicant,
  validateApplicants,
  validateEventId,
  validatePolicyDocument,
  validateSimulationRequest,
  validateWebhookTimestamp,
} from './validation.js';
import { RealtimeHub } from './websocket.js';

// The backend factory is authoritative for which store is active. In sub0 mode it never opens
// SQLite and fails closed without configuration; the Sub0 adapter/client and the sub0:* scripts
// are the Sub0 integration surface. The demo HTTP data-plane below runs in local-reference mode.
const backend = createBackend(config);
const database = backend.database;
if (backend.mode === 'local-reference' && !database.runById(demoOrganizationId, 'seed-broken')) {
  seed(database);
}

const publicRoot = path.join(root, 'public');
const limiter = new RateLimiter();
const realtimeHub = new RealtimeHub({
  getRun: (runId) => database?.runByIdAnyOrganization(runId),
  authorize: verifyRealtimeToken,
});
const simulation = new SimulationService(database, realtimeHub);
if (backend.mode === 'local-reference' && config.embeddedWorker) simulation.kick();

const server = http.createServer(handleRequest);
server.on('upgrade', (request, socket) => realtimeHub.upgrade(request, socket));

async function handleRequest(request, response) {
  const startedAt = Date.now();
  const correlationId = sanitizeCorrelationId(request.headers['x-correlation-id']) || uid('req');
  response.setHeader('x-correlation-id', correlationId);
  response.on('finish', () => {
    log('info', 'http.request.completed', {
      correlationId,
      method: request.method,
      path: request.url?.split('?')[0],
      status: response.statusCode,
      durationMs: Date.now() - startedAt,
      ip: clientIp(request),
    });
  });

  try {
    const url = new URL(request.url || '/', 'http://ruletwin.local');
    if (url.pathname.startsWith('/api/')) {
      await routeApi(request, response, url, correlationId);
      return;
    }
    serveStatic(request, response, url.pathname);
  } catch (error) {
    handleError(response, error, correlationId);
  }
}

async function routeApi(request, response, url, correlationId) {
  if (request.method === 'GET' && url.pathname === '/api/health') {
    sendJson(response, 200, { status: 'healthy', ...database.health(), timestamp: now() });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/session') {
    limiter.consume(`session:${clientIp(request)}`, { limit: 30, windowMs: 60_000 });
    sendJson(response, 201, createDemoSession());
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/bootstrap') {
    const session = requireSession(request);
    sendJson(response, 200, bootstrapPayload(session.organizationId));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/compile') {
    const session = requireSession(request);
    limiter.consume(`compile:${session.sid}`, { limit: 60, windowMs: 60_000 });
    const body = await readJson(request);
    sendJson(response, 200, compilePolicy(validatePolicyDocument(body.policy)));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/datasets') {
    const session = requireSession(request);
    limiter.consume(`dataset:${session.sid}`, { limit: 10, windowMs: 60_000 });
    const contentType = String(request.headers['content-type'] || '').split(';')[0];
    invariant(contentType === 'text/csv', 415, 'UNSUPPORTED_MEDIA_TYPE', 'Dataset uploads require Content-Type: text/csv.');
    const csv = await readRawBody(request, config.maxCsvBytes);
    const rows = validateApplicants(parseCsv(csv));
    const name = sanitizeFileName(request.headers['x-file-name']) || 'Uploaded dataset.csv';
    const dataset = database.saveDataset(
      session.organizationId,
      name,
      rows,
      datasetChecksum(rows),
    );
    database.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'dataset.uploaded',
      'dataset',
      dataset.id,
      { rows: dataset.row_count, checksum: dataset.checksum, duplicate: Boolean(dataset.duplicate) },
    );
    sendJson(response, dataset.duplicate ? 200 : 201, datasetMetadata(dataset));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/simulations') {
    const session = requireSession(request);
    limiter.consume(`simulation:${session.sid}`, { limit: 20, windowMs: 60_000 });
    const body = validateSimulationRequest(await readJson(request));
    body.injectFailure = config.faultInjection && body.injectFailure;
    const run = simulation.start(session, body, correlationId);
    const realtimeToken = createRealtimeToken(session, run.id);
    sendJson(response, run.duplicate ? 200 : 202, { ...run, realtimeToken });
    return;
  }

  const runMatch = url.pathname.match(/^\/api\/simulations\/([A-Za-z0-9._:-]+)$/);
  if (request.method === 'GET' && runMatch) {
    const session = requireSession(request);
    const run = database.summary(session.organizationId, runMatch[1]);
    invariant(run, 404, 'RUN_NOT_FOUND', 'Simulation run was not found.');
    sendJson(response, 200, run);
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/compare') {
    const session = requireSession(request);
    const leftId = url.searchParams.get('left') || 'seed-broken';
    const rightId = url.searchParams.get('right') || 'seed-fixed';
    const left = database.summary(session.organizationId, leftId);
    const right = database.summary(session.organizationId, rightId);
    invariant(left && right, 404, 'RUN_NOT_FOUND', 'Both comparison runs must exist.');
    invariant(left.dataset_id === right.dataset_id, 409, 'DATASET_MISMATCH', 'Policy versions can be compared only on the same dataset snapshot.');
    sendJson(response, 200, {
      left,
      right,
      ...compare(
        database.results(leftId).map((result) => result.trace),
        database.results(rightId).map((result) => result.trace),
      ),
    });
    return;
  }

  const traceMatch = url.pathname.match(/^\/api\/traces\/([A-Za-z0-9._:-]+)\/([A-Za-z0-9._:-]+)$/);
  if (request.method === 'GET' && traceMatch) {
    const session = requireSession(request);
    const trace = database.trace(session.organizationId, traceMatch[1], traceMatch[2]);
    invariant(trace, 404, 'TRACE_NOT_FOUND', 'Decision trace was not found.');
    sendJson(response, 200, trace);
    return;
  }

  const policyMatch = url.pathname.match(/^\/api\/policies\/([A-Za-z0-9._:-]+)$/);
  if (request.method === 'PUT' && policyMatch) {
    const session = requireSession(request);
    invariant(session.role === 'owner', 403, 'ROLE_FORBIDDEN', 'Only owners can edit policy drafts in this demo.');
    const body = await readJson(request);
    const policy = validatePolicyDocument(body.policy);
    invariant(policy.version === policyMatch[1], 422, 'POLICY_VERSION_MISMATCH', 'Policy version does not match the URL.');
    const compilation = compilePolicy(policy);
    invariant(compilation.valid, 422, 'INVALID_POLICY', 'Policy contains compiler errors.', { findings: compilation.findings });
    const saved = database.saveDraft(
      session.organizationId,
      policyMatch[1],
      policy,
      compilation.hash,
      Number(body.expectedRevision),
    );
    database.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'policy.saved',
      'policy',
      policyMatch[1],
      { revision: saved.revision, hash: saved.hash },
    );
    sendJson(response, 200, publicPolicyRecord(saved));
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/publish') {
    const session = requireSession(request);
    invariant(session.role === 'owner', 403, 'ROLE_FORBIDDEN', 'Only owners can publish policy versions.');
    const body = await readJson(request);
    const version = String(body.version || '');
    const stored = database.getPolicy(session.organizationId, version);
    invariant(stored, 404, 'POLICY_NOT_FOUND', 'Policy version was not found.');
    const compilation = compilePolicy(stored.policy);
    invariant(compilation.publishable, 422, 'NOT_PUBLISHABLE', 'Policy still has blocking findings.', {
      findings: compilation.findings,
    });
    const published = database.publishPolicy(session.organizationId, version, String(body.hash || ''));
    database.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'policy.published',
      'policy',
      version,
      { hash: published.hash },
    );
    sendJson(response, 200, {
      status: published.status,
      version,
      hash: published.hash,
      endpoint: '/api/v1/evaluate/west-africa-creator-launch-v2',
    });
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/published/2-fixed/edit') {
    const session = requireSession(request);
    const stored = database.getPolicy(session.organizationId, '2-fixed');
    invariant(stored?.status === 'published', 409, 'POLICY_NOT_PUBLISHED', 'Publish version 2 before testing immutability.');
    database.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'policy.edit_denied',
      'policy',
      '2-fixed',
      { reason: 'immutable' },
    );
    throw new HttpError(403, 'PUBLISHED_VERSION_IMMUTABLE', 'Published versions cannot be edited. Create a new draft.');
  }

  if (request.method === 'POST' && url.pathname === '/api/v1/evaluate/west-africa-creator-launch-v2') {
    const apiIdentity = requireApiKey(request);
    limiter.consume(`evaluate:${clientIp(request)}`, { limit: 120, windowMs: 60_000 });
    const body = await readJson(request);
    const evaluation = evaluatePublished(apiIdentity.organizationId, body.applicant || body);
    database.audit(
      apiIdentity.organizationId,
      'api-consumer',
      correlationId,
      'evaluation.completed',
      'evaluation',
      evaluation.traceHash,
      { decision: evaluation.decision },
    );
    sendJson(response, 200, evaluation);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/demo/evaluate') {
    const session = requireSession(request);
    const body = await readJson(request);
    const evaluation = evaluatePublished(session.organizationId, body.applicant || body);
    database.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'evaluation.completed',
      'evaluation',
      evaluation.traceHash,
      { decision: evaluation.decision, mode: 'demo-session' },
    );
    sendJson(response, 200, evaluation);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/v1/webhooks/west-africa-creator-launch-v2') {
    limiter.consume(`webhook:${clientIp(request)}`, { limit: 120, windowMs: 60_000 });
    const raw = await readRawBody(request, config.maxJsonBytes);
    const result = processWebhook(request.headers, raw, correlationId);
    sendJson(response, 200, result);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/demo/webhook-replay') {
    const session = requireSession(request);
    const body = await readJson(request);
    const applicant = validateApplicant(body.applicant || body);
    const raw = JSON.stringify({ applicant });
    const eventId = uid('evt');
    const timestamp = String(Date.now());
    const signature = hmac(config.webhookSecret, `${timestamp}.${raw}`);
    const headers = {
      'x-event-id': eventId,
      'x-ruletwin-timestamp': timestamp,
      'x-ruletwin-signature': signature,
    };
    const first = processWebhook(headers, raw, correlationId, session);
    const retry = processWebhook(headers, raw, correlationId, session);
    sendJson(response, 200, {
      first: { duplicate: first.duplicate, traceHash: first.traceHash },
      retry: { duplicate: retry.duplicate, traceHash: retry.traceHash },
      sameEvaluation: first.traceHash === retry.traceHash,
    });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/audit') {
    const session = requireSession(request);
    sendJson(response, 200, { events: database.audits(session.organizationId) });
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/architecture/status') {
    sendJson(response, 200, architectureStatus());
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/reset') {
    const session = requireSession(request);
    invariant(config.publicDemoMode, 404, 'NOT_FOUND', 'Demo reset is disabled.');
    invariant(session.role === 'owner', 403, 'ROLE_FORBIDDEN', 'Only owners can reset the demo.');
    invariant(
      database.activeRunCount(session.organizationId) === 0,
      409,
      'SIMULATION_ACTIVE',
      'Wait for active simulations to finish before resetting the demo.',
    );
    seed(database, { actorId: session.sub, correlationId });
    sendJson(response, 200, { status: 'reset' });
    return;
  }

  if (request.method === 'OPTIONS') {
    response.writeHead(204, securityHeaders());
    response.end();
    return;
  }

  throw new HttpError(404, 'NOT_FOUND', 'API route was not found.');
}

function bootstrapPayload(organizationId) {
  const left = database.summary(organizationId, 'seed-broken');
  const right = database.summary(organizationId, 'seed-fixed');
  const brokenRecord = database.getPolicy(organizationId, '1-broken');
  const fixedRecord = database.getPolicy(organizationId, '2-fixed');
  invariant(left && right && brokenRecord && fixedRecord, 503, 'DEMO_NOT_SEEDED', 'The demo workspace is not seeded.');
  return {
    product: { name: 'RuleTwin', tagline: 'Test policy before it tests people.' },
    policies: {
      broken: {
        ...brokenRecord.policy,
        hash: brokenRecord.hash,
        revision: brokenRecord.revision,
        compile: compilePolicy(brokenRecord.policy),
      },
      fixed: {
        ...fixedRecord.policy,
        hash: fixedRecord.hash,
        revision: fixedRecord.revision,
        compile: compilePolicy(fixedRecord.policy),
      },
    },
    benchmark: {
      broken: left,
      fixed: right,
      decisionFlips: compare(
        database.results(left.id).map((result) => result.trace),
        database.results(right.id).map((result) => result.trace),
      ).decisionFlips,
    },
    datasets: database.listDatasets(organizationId),
    published: database.listPolicies(organizationId),
    audit: database.audits(organizationId),
    architecture: architectureStatus(),
  };
}

function evaluatePublished(organizationId, inputApplicant) {
  const stored = database.getPolicy(organizationId, '2-fixed');
  invariant(stored?.status === 'published', 409, 'POLICY_NOT_PUBLISHED', 'The decision API is unavailable until version 2 is published.');
  return evaluatePolicy(stored.policy, validateApplicant(inputApplicant), { evaluatedAt: now() });
}

function processWebhook(headers, raw, correlationId, session = undefined) {
  const timestamp = validateWebhookTimestamp(headers['x-ruletwin-timestamp']);
  const eventId = validateEventId(headers['x-event-id']);
  const expectedSignature = hmac(config.webhookSecret, `${timestamp}.${raw}`);
  invariant(
    safeHex(headers['x-ruletwin-signature'], expectedSignature),
    401,
    'INVALID_SIGNATURE',
    'Webhook signature is invalid.',
  );
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Webhook body must contain valid JSON.');
  }
  const applicant = validateApplicant(body.applicant || body);
  const evaluation = evaluatePublished(demoOrganizationId, applicant);
  const stored = database.saveWebhook(
    demoOrganizationId,
    'demo-form',
    eventId,
    hash(body),
    evaluation,
  );
  database.audit(
    demoOrganizationId,
    session?.sub || 'webhook',
    correlationId,
    stored.duplicate ? 'webhook.duplicate' : 'webhook.processed',
    'webhook',
    eventId,
    { decision: stored.evaluation.decision },
  );
  return { ...stored.evaluation, duplicate: stored.duplicate };
}

function readSub0Verification() {
  try {
    const raw = fs.readFileSync(path.join(root, 'docs/sub0-verification.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function architectureStatus() {
  const health = database ? database.health() : { database: false, queuedJobs: 0, runningJobs: 0 };
  const sub0Configured = Boolean(config.sub0BaseUrl);
  const verification = readSub0Verification();
  const sub0Verified = Boolean(verification?.verifiedAt);
  return {
    mode: backend.mode,
    backend: backend.describe(),
    sub0: {
      configured: sub0Configured,
      verified: sub0Verified,
      // Never expose the token; only a redacted origin.
      baseUrlHost: sub0Configured ? safeHost(config.sub0BaseUrl) : null,
      lastVerifiedAt: verification?.verifiedAt || null,
      demoRunIds: verification?.demoRunIds || null,
      datasetChecksum: verification?.datasetChecksum || null,
      policyHashes: verification?.policyHashes || null,
      benchmark: verification?.benchmark || null,
    },
    compliance: {
      localReferenceImplemented: true,
      sub0BackendDefined: true,
      sub0BackendDeployed: sub0Verified,
      lingoqlDeploymentVerified: sub0Verified,
      note: sub0Verified
        ? 'Sub0 backend verified against a deployed project.'
        : 'Sub0 models/ABIs/adapter are implemented; live Sub0 verification pending account deployment.',
    },
    services: [
      { name: 'Visual frontend', status: 'healthy', role: 'Editable policy scope, simulations and traces' },
      {
        name: backend.mode === 'sub0' ? 'Sub0 backend adapter' : 'Local reference adapter',
        status: backend.mode === 'sub0' ? (sub0Verified ? 'healthy' : 'configured') : health.database ? 'healthy' : 'degraded',
        role: 'Authoritative persistence via the active backend',
      },
      { name: 'Durable job queue', status: 'healthy', role: `${health.queuedJobs} queued · ${health.runningJobs} running` },
      { name: 'Simulation worker', status: config.embeddedWorker ? 'embedded' : 'external', role: 'Idempotent persisted shards and retry recovery' },
      { name: 'Realtime channel', status: 'healthy', role: 'Token-scoped WebSocket progress with polling fallback' },
      { name: 'Cron reconciler', status: 'available', role: 'Stale-job detection via npm run reconcile / reconcile-stale-jobs ABI' },
      {
        name: 'Sub0 production backend',
        status: sub0Verified ? 'verified' : sub0Configured ? 'configured' : 'defined',
        role: '13 models, 22 ABIs, tenant policies, unique-index migration in sub0/',
      },
      {
        name: 'LingoQL infrastructure',
        status: sub0Verified ? 'verified' : 'integration-required',
        role: 'Deployment target; verified only after account deployment + benchmark',
      },
    ],
    invariants: [
      'Deterministic evaluations',
      'Published-version immutability',
      'At-least-once-safe jobs',
      'Timestamped signed idempotent webhooks',
      'Bounded validated inputs',
    ],
  };
}

async function readJson(request) {
  const contentType = String(request.headers['content-type'] || '').split(';')[0];
  invariant(
    contentType === 'application/json' || contentType === '',
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Request body must use Content-Type: application/json.',
  );
  const raw = await readRawBody(request, config.maxJsonBytes);
  if (raw.length === 0) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'INVALID_JSON', 'Request body must contain valid JSON.');
  }
}

async function readRawBody(request, maxBytes) {
  const declaredLength = Number(request.headers['content-length'] || 0);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Payload may not exceed ${maxBytes} bytes.`);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new HttpError(413, 'PAYLOAD_TOO_LARGE', `Payload may not exceed ${maxBytes} bytes.`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    ...securityHeaders(),
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  response.end(body);
}

function handleError(response, error, correlationId) {
  const status = error instanceof HttpError ? error.status : 500;
  const code = error instanceof HttpError ? error.code : 'INTERNAL_ERROR';
  const message =
    error instanceof HttpError
      ? error.message
      : 'An unexpected server error occurred. Use the correlation ID to inspect logs.';
  if (status >= 500) log('error', 'http.request.failed', { correlationId, error });
  else log('warn', 'http.request.rejected', { correlationId, status, code, message });
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, status, {
    error: { code, message, details: error instanceof HttpError ? error.details : undefined },
    correlationId,
  });
}

function serveStatic(request, response, pathname) {
  if (!['GET', 'HEAD'].includes(request.method)) {
    throw new HttpError(405, 'METHOD_NOT_ALLOWED', 'Static resources support only GET and HEAD.');
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, 'BAD_PATH', 'Path is not valid UTF-8.');
  }
  const requested = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  const resolved = path.resolve(publicRoot, requested);
  invariant(
    resolved === publicRoot || resolved.startsWith(`${publicRoot}${path.sep}`),
    400,
    'BAD_PATH',
    'Path traversal is not allowed.',
  );

  let file = resolved;
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (path.extname(requested)) throw new HttpError(404, 'ASSET_NOT_FOUND', 'Static asset was not found.');
    file = path.join(publicRoot, 'index.html');
  }
  const extension = path.extname(file);
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
  };
  const stat = fs.statSync(file);
  response.writeHead(200, {
    ...securityHeaders(),
    'content-type': types[extension] || 'application/octet-stream',
    'content-length': stat.size,
    'cache-control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  if (request.method === 'HEAD') response.end();
  else fs.createReadStream(file).pipe(response);
}

function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy':
      "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  };
}

function clientIp(request) {
  if (config.trustProxy) {
    const forwarded = String(request.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return request.socket.remoteAddress || 'unknown';
}

function sanitizeCorrelationId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._:-]{1,80}$/.test(value) ? value : null;
}

function safeHost(value) {
  try {
    return new URL(value).host;
  } catch {
    return null;
  }
}

function sanitizeFileName(value) {
  if (typeof value !== 'string') return null;
  const name = value.replace(/[\r\n\\/]/g, '_').slice(0, 120).trim();
  return name || null;
}

function datasetMetadata(dataset) {
  return {
    id: dataset.id,
    name: dataset.name,
    checksum: dataset.checksum,
    row_count: dataset.row_count,
    created_at: dataset.created_at,
    duplicate: Boolean(dataset.duplicate),
  };
}

function publicPolicyRecord(record) {
  return {
    version: record.version,
    status: record.status,
    revision: record.revision,
    hash: record.hash,
    updated_at: record.updated_at,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (backend.mode === 'sub0') {
    // Fail closed: the Sub0 backend definition + adapter are ready, but the demo HTTP data-plane
    // routes below are the local-reference path. Serving them live requires the deployed Sub0
    // project (run sub0:bootstrap / sub0:verify). We refuse to serve SQLite labelled as Sub0.
    log('error', 'server.sub0_runtime_pending', {
      message:
        'BACKEND_MODE=sub0: use npm run sub0:validate / sub0:health / sub0:bootstrap / sub0:verify against a deployed project. The demo HTTP server runs only in local-reference mode.',
    });
    process.exit(1);
  }
  server.listen(config.port, '0.0.0.0', () => {
    log('info', 'server.started', {
      url: `http://localhost:${config.port}`,
      mode: backend.mode,
      publicDemoMode: config.publicDemoMode,
      embeddedWorker: config.embeddedWorker,
    });
  });
}

function shutdown(signal) {
  log('info', 'server.shutdown', { signal });
  realtimeHub.close();
  server.close(() => backend.close());
}
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

export { database as db, server };
