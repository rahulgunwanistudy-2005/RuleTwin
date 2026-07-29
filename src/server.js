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
import { demoDatasetId, root, seedWorkspace } from './demo.js';
import { HttpError, invariant } from './errors.js';
import { log } from './logger.js';
import { compare, compilePolicy, evaluatePolicy } from './policy-engine.js';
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

// ── Server construction ─────────────────────────────────────────────────────────────────────
// The route layer is adapter-independent: every authoritative operation goes through the injected
// `backend` domain contract. It never imports `DB`, never executes SQLite, and never speaks raw
// Sub0 ABI syntax. The same route implementation serves both BACKEND_MODE=local-reference (SQLite)
// and BACKEND_MODE=sub0 (Sub0 ABIs) — only the injected backend differs.
export function createServer({ backend, realtimeHub, simulation, seeder, limiter = new RateLimiter() }) {
  const publicRoot = path.join(root, 'public');
  const serviceContext = { token: config.sub0ServiceToken };

  const server = http.createServer((request, response) => handleRequest(request, response));
  server.on('upgrade', (request, socket) => {
    realtimeHub.upgrade(request, socket).catch((error) => {
      log('warn', 'websocket.upgrade.error', { error });
      if (!socket.destroyed) socket.destroy();
    });
  });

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
      const health = await backend.health();
      sendJson(response, 200, { ...health, status: 'healthy', timestamp: now() });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/session') {
      limiter.consume(`session:${clientIp(request)}`, { limit: 30, windowMs: 60_000 });
      sendJson(response, 201, createDemoSession());
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/bootstrap') {
      const session = requireSession(request);
      sendJson(response, 200, await bootstrapPayload(session));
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
      const dataset = await backend.registerDataset({
        principal: session,
        organizationId: session.organizationId,
        name,
        rows,
        checksum: datasetChecksum(rows),
      });
      await backend.appendAudit({
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        action: 'dataset.uploaded',
        resourceType: 'dataset',
        resourceId: dataset.id,
        metadata: { rows: dataset.rowCount, checksum: dataset.checksum, duplicate: Boolean(dataset.duplicate) },
      });
      sendJson(response, dataset.duplicate ? 200 : 201, datasetMetadata(dataset));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/simulations') {
      const session = requireSession(request);
      limiter.consume(`simulation:${session.sid}`, { limit: 20, windowMs: 60_000 });
      const body = validateSimulationRequest(await readJson(request));
      body.injectFailure = config.faultInjection && body.injectFailure;
      const run = await simulation.start(session, body, correlationId);
      const realtimeToken = createRealtimeToken(session, run.id);
      sendJson(response, run.duplicate ? 200 : 202, { ...run, realtimeToken });
      return;
    }

    const runMatch = url.pathname.match(/^\/api\/simulations\/([A-Za-z0-9._:-]+)$/);
    if (request.method === 'GET' && runMatch) {
      const session = requireSession(request);
      const run = await backend.getSimulation({ principal: session, organizationId: session.organizationId, runId: runMatch[1] });
      invariant(run, 404, 'RUN_NOT_FOUND', 'Simulation run was not found.');
      sendJson(response, 200, run);
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/compare') {
      const session = requireSession(request);
      const organizationId = session.organizationId;
      const leftId = url.searchParams.get('left') || 'seed-broken';
      const rightId = url.searchParams.get('right') || 'seed-fixed';
      const left = await backend.getSimulation({ principal: session, organizationId, runId: leftId });
      const right = await backend.getSimulation({ principal: session, organizationId, runId: rightId });
      invariant(left && right, 404, 'RUN_NOT_FOUND', 'Both comparison runs must exist.');
      invariant(left.dataset_id === right.dataset_id, 409, 'DATASET_MISMATCH', 'Policy versions can be compared only on the same dataset snapshot.');
      invariant(
        left.status === 'completed' && right.status === 'completed',
        409,
        'RUN_NOT_COMPLETE',
        'Both runs must be completed before they can be compared.',
      );
      const leftResults = await backend.getSimulationResults({ principal: session, organizationId, runId: leftId });
      const rightResults = await backend.getSimulationResults({ principal: session, organizationId, runId: rightId });
      sendJson(response, 200, {
        left,
        right,
        ...compare(
          leftResults.map((result) => result.trace),
          rightResults.map((result) => result.trace),
        ),
      });
      return;
    }

    const traceMatch = url.pathname.match(/^\/api\/traces\/([A-Za-z0-9._:-]+)\/([A-Za-z0-9._:-]+)$/);
    if (request.method === 'GET' && traceMatch) {
      const session = requireSession(request);
      const trace = await backend.getDecisionTrace({
        principal: session,
        organizationId: session.organizationId,
        runId: traceMatch[1],
        applicantId: traceMatch[2],
      });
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
      const saved = await backend.savePolicyDraft({
        principal: session,
        organizationId: session.organizationId,
        version: policyMatch[1],
        policy,
        contentHash: compilation.hash,
        expectedRevision: Number(body.expectedRevision),
      });
      await backend.appendAudit({
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        action: 'policy.saved',
        resourceType: 'policy',
        resourceId: policyMatch[1],
        metadata: { revision: saved.revision, hash: saved.hash },
      });
      sendJson(response, 200, publicPolicyRecord(saved));
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/publish') {
      const session = requireSession(request);
      invariant(session.role === 'owner', 403, 'ROLE_FORBIDDEN', 'Only owners can publish policy versions.');
      const body = await readJson(request);
      const version = String(body.version || '');
      const stored = await backend.getPolicyVersion({ principal: session, organizationId: session.organizationId, version });
      invariant(stored, 404, 'POLICY_NOT_FOUND', 'Policy version was not found.');
      const compilation = compilePolicy(stored.policy);
      invariant(compilation.publishable, 422, 'NOT_PUBLISHABLE', 'Policy still has blocking findings.', {
        findings: compilation.findings,
      });
      const published = await backend.publishPolicy({
        principal: session,
        organizationId: session.organizationId,
        version,
        expectedHash: String(body.hash || ''),
      });
      await backend.appendAudit({
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        action: 'policy.published',
        resourceType: 'policy',
        resourceId: version,
        metadata: { hash: published.hash },
      });
      sendJson(response, 200, {
        status: published.status,
        version,
        hash: published.hash,
        endpoint: `/api/v1/evaluate/${config.sub0PublishedSlug}`,
      });
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/published/2-fixed/edit') {
      const session = requireSession(request);
      const stored = await backend.getPolicyVersion({ principal: session, organizationId: session.organizationId, version: '2-fixed' });
      invariant(stored?.status === 'published', 409, 'POLICY_NOT_PUBLISHED', 'Publish version 2 before testing immutability.');
      await backend.appendAudit({
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        action: 'policy.edit_denied',
        resourceType: 'policy',
        resourceId: '2-fixed',
        metadata: { reason: 'immutable' },
      });
      throw new HttpError(403, 'PUBLISHED_VERSION_IMMUTABLE', 'Published versions cannot be edited. Create a new draft.');
    }

    if (request.method === 'POST' && url.pathname === `/api/v1/evaluate/${config.sub0PublishedSlug}`) {
      const apiIdentity = requireApiKey(request);
      limiter.consume(`evaluate:${clientIp(request)}`, { limit: 120, windowMs: 60_000 });
      const body = await readJson(request);
      const evaluation = await evaluatePublished(apiIdentity.organizationId, body.applicant || body, correlationId, apiIdentity.apiKeyHash);
      await backend.recordEvaluation({
        organizationId: apiIdentity.organizationId,
        actorId: 'api-consumer',
        correlationId,
        evaluation,
        source: 'published-api',
      });
      sendJson(response, 200, evaluation);
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/demo/evaluate') {
      const session = requireSession(request);
      const body = await readJson(request);
      const evaluation = await evaluatePublished(session.organizationId, body.applicant || body, correlationId);
      await backend.recordEvaluation({
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        evaluation,
        source: 'demo-session',
      });
      sendJson(response, 200, evaluation);
      return;
    }

    if (request.method === 'POST' && url.pathname === `/api/v1/webhooks/${config.sub0PublishedSlug}`) {
      limiter.consume(`webhook:${clientIp(request)}`, { limit: 120, windowMs: 60_000 });
      const raw = await readRawBody(request, config.maxJsonBytes);
      const result = await processWebhook(request.headers, raw, correlationId);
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
      const first = await processWebhook(headers, raw, correlationId, session);
      const retry = await processWebhook(headers, raw, correlationId, session);
      sendJson(response, 200, {
        first: { duplicate: first.duplicate, traceHash: first.traceHash },
        retry: { duplicate: retry.duplicate, traceHash: retry.traceHash },
        sameEvaluation: first.traceHash === retry.traceHash,
      });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/audit') {
      const session = requireSession(request);
      const events = await backend.listAudit({ principal: session, organizationId: session.organizationId });
      sendJson(response, 200, { events });
      return;
    }

    if (request.method === 'GET' && url.pathname === '/api/architecture/status') {
      sendJson(response, 200, await architectureStatus());
      return;
    }

    if (request.method === 'POST' && url.pathname === '/api/reset') {
      const session = requireSession(request);
      invariant(config.publicDemoMode, 404, 'NOT_FOUND', 'Demo reset is disabled.');
      invariant(session.role === 'owner', 403, 'ROLE_FORBIDDEN', 'Only owners can reset the demo.');
      const active = await backend.getActiveRunCount({ principal: session, organizationId: session.organizationId });
      invariant(active === 0, 409, 'SIMULATION_ACTIVE', 'Wait for active simulations to finish before resetting the demo.');
      const result = await backend.resetDemo({
        principal: session,
        organizationId: session.organizationId,
        actorId: session.sub,
        correlationId,
        seeder: () => seeder({ actorId: session.sub, correlationId }),
      });
      sendJson(response, 200, { status: result.status || 'reset' });
      return;
    }

    if (request.method === 'OPTIONS') {
      response.writeHead(204, securityHeaders());
      response.end();
      return;
    }

    throw new HttpError(404, 'NOT_FOUND', 'API route was not found.');
  }

  async function bootstrapPayload(session) {
    const workspace = await backend.getWorkspaceBootstrap({ principal: session });
    const brokenRecord = workspace.policies['1-broken'];
    const fixedRecord = workspace.policies['2-fixed'];
    const left = workspace.seedRuns.broken;
    const right = workspace.seedRuns.fixed;
    invariant(left && right && brokenRecord && fixedRecord, 503, 'DEMO_NOT_SEEDED', 'The demo workspace is not seeded.');
    const decisionFlips = compare(
      workspace.seedResults.broken.map((result) => result.trace),
      workspace.seedResults.fixed.map((result) => result.trace),
    ).decisionFlips;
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
      benchmark: { broken: left, fixed: right, decisionFlips },
      datasets: workspace.datasets,
      published: workspace.published,
      audit: workspace.audit,
      architecture: await architectureStatus(),
    };
  }

  async function evaluatePublished(organizationId, inputApplicant, correlationId, apiKeyHash) {
    const resolved = await backend.resolvePublishedPolicy({
      organizationId,
      version: '2-fixed',
      endpointSlug: config.sub0PublishedSlug,
      apiKeyHash,
      correlationId,
    });
    invariant(
      resolved && resolved.status === 'published',
      409,
      'POLICY_NOT_PUBLISHED',
      'The decision API is unavailable until version 2 is published.',
    );
    return evaluatePolicy(resolved.policy, validateApplicant(inputApplicant), { evaluatedAt: now() });
  }

  async function processWebhook(headers, raw, correlationId, session = undefined) {
    const timestamp = validateWebhookTimestamp(headers['x-ruletwin-timestamp']);
    const eventId = validateEventId(headers['x-event-id']);
    const expectedSignature = hmac(config.webhookSecret, `${timestamp}.${raw}`);
    invariant(safeHex(headers['x-ruletwin-signature'], expectedSignature), 401, 'INVALID_SIGNATURE', 'Webhook signature is invalid.');
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new HttpError(400, 'INVALID_JSON', 'Webhook body must contain valid JSON.');
    }
    const applicant = validateApplicant(body.applicant || body);
    const evaluation = await evaluatePublished(demoOrganizationId, applicant, correlationId);
    const stored = await backend.recordWebhookEvent({
      organizationId: demoOrganizationId,
      provider: 'demo-form',
      eventId,
      payloadHash: hash(body),
      evaluation,
    });
    await backend.appendAudit({
      organizationId: demoOrganizationId,
      actorId: session?.sub || 'webhook',
      correlationId,
      action: stored.duplicate ? 'webhook.duplicate' : 'webhook.processed',
      resourceType: 'webhook',
      resourceId: eventId,
      metadata: { decision: evaluation.decision },
    });
    return { ...evaluation, duplicate: stored.duplicate };
  }

  async function architectureStatus() {
    const health = await backend.health();
    const describe = backend.describe();
    const sub0Configured = Boolean(config.sub0BaseUrl);
    const verification = readSub0Verification();
    const sub0Verified = Boolean(verification?.verifiedAt);
    return {
      mode: backend.mode,
      backend: describe,
      sub0: {
        configured: sub0Configured,
        connected: backend.mode === 'sub0' ? Boolean(health?.reachable) : false,
        verified: sub0Verified,
        // Never expose the token; only a redacted origin.
        baseUrlHost: sub0Configured ? safeHost(config.sub0BaseUrl) : null,
        lastHealthCheckAt: now(),
        lastVerifiedAt: verification?.verifiedAt || null,
        modelAbiVersion: '13-models/22-abis',
        demoRunIds: verification?.demoRunIds || null,
        datasetChecksum: verification?.datasetChecksum || null,
        policyHashes: verification?.policyHashes || null,
        benchmark: verification?.benchmark || null,
      },
      compliance: {
        localReferenceImplemented: true,
        sub0BackendDefined: true,
        sub0DataPlaneWired: true,
        sub0BackendDeployed: sub0Verified,
        lingoqlDeploymentVerified: sub0Verified,
        localReferenceWarning:
          backend.mode === 'local-reference'
            ? 'Serving through the local-reference (SQLite) backend. Set BACKEND_MODE=sub0 with a deployed project for the authoritative path.'
            : null,
        note: sub0Verified
          ? 'Sub0 backend verified against a deployed project.'
          : backend.mode === 'sub0'
            ? 'Serving through the Sub0 adapter; live project verification pending account deployment.'
            : 'Sub0 models/ABIs/adapter are implemented and wired; live Sub0 verification pending account deployment.',
      },
      services: [
        { name: 'Visual frontend', status: 'healthy', role: 'Editable policy scope, simulations and traces' },
        {
          name: backend.mode === 'sub0' ? 'Sub0 backend adapter' : 'Local reference adapter',
          status: backend.mode === 'sub0' ? (health?.reachable ? 'healthy' : 'degraded') : health?.database ? 'healthy' : 'degraded',
          role: 'Authoritative persistence via the active backend contract',
        },
        { name: 'Durable job queue', status: 'healthy', role: `${health?.queuedJobs ?? 0} queued · ${health?.runningJobs ?? 0} running` },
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

  return server;
}

// ── Shared request/response helpers ─────────────────────────────────────────────────────────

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

function securityHeaders() {
  return {
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
    'content-security-policy':
      "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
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
    row_count: dataset.rowCount ?? dataset.row_count,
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

function readSub0Verification() {
  try {
    const raw = fs.readFileSync(path.join(root, 'docs/sub0-verification.json'), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// ── Module-level wiring (default local-reference server used by `npm start` + local api tests) ──

const backend = createBackend(config);
const serviceContext = { token: config.sub0ServiceToken };
const realtimeHub = new RealtimeHub({
  getRun: (runId) => backend.getRunForRealtime({ serviceContext, runId }),
  authorize: verifyRealtimeToken,
});
const simulation = new SimulationService(backend, realtimeHub, { serviceContext });
const seeder = (options) => seedWorkspace(backend, options);
const server = createServer({ backend, realtimeHub, simulation, seeder });

// Seed the local-reference workspace once at startup. In sub0 mode the workspace is seeded by
// `npm run sub0:bootstrap` against the deployed project, never here.
if (backend.mode === 'local-reference') {
  const seeded = await backend.getSimulation({ organizationId: demoOrganizationId, runId: 'seed-broken' });
  if (!seeded) await seedWorkspace(backend);
  if (config.embeddedWorker) simulation.kick();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (backend.mode === 'sub0') {
    const health = await backend.health();
    log('info', 'server.sub0_health', { reachable: Boolean(health?.reachable), host: safeHost(config.sub0BaseUrl) });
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

export { backend, seedWorkspace, server };
export const db = backend.database;
export { demoDatasetId };
