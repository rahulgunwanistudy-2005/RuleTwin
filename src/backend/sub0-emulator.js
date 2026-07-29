import { now, uid } from '../utils.js';

// ── In-memory Sub0 emulator ───────────────────────────────────────────────────────────────────
//
// A pure-JavaScript, stateful stand-in for a deployed Sub0/PostgreSQL project. It exposes a
// `fetchImpl` that the real Sub0Client speaks to over its normal HTTP contract, so the ENTIRE
// production path — routes → contract → Sub0Adapter → Sub0Client → HTTP — is exercised end to end
// in sub0 mode, without any live credentials and WITHOUT ever importing node:sqlite.
//
// It is used only by the sub0 data-plane tests and by an explicit local `sub0` demo wiring; it is
// never used by `npm start` in sub0 mode (which connects to the configured live project).
//
// Authorization model (mirrors the authored ABIs): a browser principal's org is taken from the
// verified token, NEVER from the request payload — so a client cannot spoof `organization_id`.
// Only the trusted service_worker principal (opaque service token) may target records by id/run.

const SHARD_COUNT = 4;

function principalFromToken(token) {
  if (!token) return { role: 'service_worker' };
  const segment = String(token).split('.')[0];
  try {
    const payload = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
    if (payload && typeof payload === 'object' && payload.organizationId && payload.kind) {
      return {
        organizationId: payload.organizationId,
        role: payload.role || 'owner',
        sub: payload.sub,
        runId: payload.runId,
        kind: payload.kind,
      };
    }
  } catch {
    // Opaque service token — fall through to service_worker.
  }
  return { role: 'service_worker' };
}

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function jsonResponse(status, body) {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, text: async () => text };
}

export class Sub0Emulator {
  constructor() {
    this.reset();
    this.fetchImpl = this.fetchImpl.bind(this);
  }

  reset() {
    this.organizations = new Map();
    this.programs = new Map();
    this.policies = new Map(); // `${org}:${version}`
    this.datasets = new Map(); // id
    this.runs = new Map(); // id
    this.jobs = []; // { id, run_id, shard_index, row_start, row_end, status, attempts, checkpoint, ... }
    this.results = new Map(); // `${run}:${applicant}`
    this.webhooks = new Map(); // `${org}:${provider}:${event}`
    this.audit = [];
    this.auditSeq = 0;
  }

  // The fetch implementation handed to Sub0Client. Any thrown ApiError becomes a non-2xx response
  // that the client maps onto the stable RuleTwin error contract.
  async fetchImpl(url, options = {}) {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const resource = segments[segments.length - 1] || null;
    // Root GET is the reachability/health probe.
    if (!resource || (options.method || 'GET') === 'GET') {
      return jsonResponse(200, { status: 'reachable' });
    }
    const token = String(options.headers?.authorization || '').replace(/^Bearer\s+/i, '');
    const principal = principalFromToken(token);
    let payload = {};
    try {
      payload = options.body ? JSON.parse(options.body) : {};
    } catch {
      return jsonResponse(400, { message: 'invalid json payload' });
    }
    const handler = EMULATOR_HANDLERS[resource];
    if (!handler) return jsonResponse(404, { message: `unknown resource ${resource}` });
    try {
      const result = handler.call(this, payload, principal);
      return jsonResponse(200, result ?? []);
    } catch (error) {
      if (error instanceof ApiError) return jsonResponse(error.status, { message: error.message });
      return jsonResponse(500, { message: 'emulator error' });
    }
  }

  // Org used for authorization: a browser principal's token org wins (payload org is ignored, so
  // it cannot be spoofed); only the service_worker may address a specific org via the payload.
  orgFor(principal, payload) {
    if (principal.role !== 'service_worker' && principal.organizationId) return principal.organizationId;
    return payload.organization_id;
  }

  assertTenant(principal, organizationId) {
    if (principal.role === 'service_worker') return;
    if (!principal.organizationId || principal.organizationId !== organizationId) {
      throw new ApiError(403, 'cross-tenant access denied');
    }
  }

  runMetrics(runId) {
    let processed = 0;
    let eligible = 0;
    for (const result of this.results.values()) {
      if (result.run_id !== runId) continue;
      processed += 1;
      if (result.decision === 'eligible') eligible += 1;
    }
    return { processed, eligible };
  }

  summaryFor(run) {
    const runResults = [...this.results.values()].filter((result) => result.run_id === run.id);
    const countriesMap = new Map();
    const reasonsMap = new Map();
    for (const result of runResults) {
      const bucket = countriesMap.get(result.country) || { country: result.country, population: 0, eligible: 0 };
      bucket.population += 1;
      if (result.decision === 'eligible') bucket.eligible += 1;
      countriesMap.set(result.country, bucket);
      if (result.decision === 'ineligible') {
        const evaluation = result.trace_json ? JSON.parse(result.trace_json) : {};
        const reason = evaluation.primaryReason || 'INELIGIBLE';
        reasonsMap.set(reason, (reasonsMap.get(reason) || 0) + 1);
      }
    }
    const jobs = this.jobs
      .filter((job) => job.run_id === run.id)
      .sort((a, b) => a.shard_index - b.shard_index)
      .map((job) => ({
        id: job.id,
        shard_index: job.shard_index,
        status: job.status,
        attempts: job.attempts,
        checkpoint: job.checkpoint,
        row_start: job.row_start,
        row_end: job.row_end,
      }));
    return {
      id: run.id,
      organization_id: run.organization_id,
      idempotency_key: run.idempotency_key,
      policy_version: run.policy_version,
      dataset_id: run.dataset_id,
      status: run.status,
      total_rows: run.total_rows,
      processed_rows: run.processed_rows,
      eligible_count: run.eligible_count,
      retry_count: run.retry_count,
      error_code: run.error_code,
      completed_at: run.completed_at,
      countries: [...countriesMap.values()].sort((a, b) => a.country.localeCompare(b.country)),
      reasons: [...reasonsMap.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
      jobs,
    };
  }
}

const EMULATOR_HANDLERS = {
  'organization-ensure'(payload) {
    const existed = this.organizations.has(payload.id);
    if (!existed) this.organizations.set(payload.id, { id: payload.id, name: payload.name, slug: payload.slug, created_at: now() });
    return [{ id: payload.id, created: !existed }];
  },

  'program-ensure'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const key = `${organizationId}:${payload.slug}`;
    const existed = this.programs.has(key);
    if (!existed) this.programs.set(key, { id: payload.id, organization_id: organizationId, slug: payload.slug, name: payload.name });
    return [{ id: payload.id, slug: payload.slug, created: !existed }];
  },

  'policy-version-ensure'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const key = `${organizationId}:${payload.version}`;
    const existing = this.policies.get(key);
    if (existing) return [{ version: existing.version, created: false, content_hash: existing.content_hash }];
    this.policies.set(key, {
      organization_id: organizationId,
      version: payload.version,
      status: payload.status,
      revision: 1,
      content_hash: payload.content_hash,
      policy_json: payload.policy_json,
      published_at: payload.status === 'published' ? now() : null,
      updated_at: now(),
    });
    return [{ version: payload.version, created: true, content_hash: payload.content_hash }];
  },

  'policy-version-get'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const record = this.policies.get(`${organizationId}:${payload.version}`);
    return record ? [record] : [];
  },

  'policy-version-list'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    return [...this.policies.values()]
      .filter((record) => record.organization_id === organizationId)
      .sort((a, b) => a.version.localeCompare(b.version));
  },

  'policy-save-draft'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const record = this.policies.get(`${organizationId}:${payload.version}`);
    if (!record) throw new ApiError(404, 'policy version not found');
    if (record.status === 'published') throw new ApiError(403, 'published version immutable');
    if (record.revision !== payload.expected_revision) throw new ApiError(409, 'stale revision conflict');
    record.revision += 1;
    record.status = 'valid';
    record.content_hash = payload.content_hash;
    record.policy_json = payload.policy_json;
    record.updated_at = now();
    return [record];
  },

  'policy-publish'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const record = this.policies.get(`${organizationId}:${payload.version}`);
    if (!record) throw new ApiError(404, 'policy version not found');
    if (record.status === 'published') {
      if (record.content_hash !== payload.expected_hash) throw new ApiError(409, 'published content_hash conflict');
      return [record];
    }
    if (record.content_hash !== payload.expected_hash) throw new ApiError(409, 'content_hash conflict after validation');
    record.status = 'published';
    record.published_at = now();
    record.updated_at = now();
    return [record];
  },

  'dataset-register'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const existing = [...this.datasets.values()].find(
      (dataset) => dataset.organization_id === organizationId && dataset.checksum === payload.checksum,
    );
    if (existing) return [{ ...existing, inserted: false }];
    const id = payload.preferred_id || uid('dataset');
    const record = {
      id,
      organization_id: organizationId,
      name: payload.name,
      checksum: payload.checksum,
      row_count: payload.row_count,
      rows_json: payload.rows_json,
      storage_url: payload.storage_url,
      created_at: now(),
    };
    this.datasets.set(id, record);
    return [{ ...record, inserted: true }];
  },

  'dataset-get'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const record = this.datasets.get(payload.dataset_id);
    if (!record || record.organization_id !== organizationId) return [];
    return [{ id: record.id, name: record.name, checksum: record.checksum, row_count: record.row_count }];
  },

  'dataset-list'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    return [...this.datasets.values()]
      .filter((record) => record.organization_id === organizationId)
      .map((record) => ({ id: record.id, name: record.name, checksum: record.checksum, row_count: record.row_count, created_at: record.created_at }));
  },

  'dataset-snapshot'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const record = this.datasets.get(payload.dataset_id);
    if (!record || record.organization_id !== organizationId) return [];
    return [{ rows_json: record.rows_json }];
  },

  'simulation-create'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const existing = [...this.runs.values()].find(
      (run) => run.organization_id === organizationId && run.idempotency_key === payload.idempotency_key,
    );
    if (existing) {
      const sameInputs = existing.policy_version === payload.policy_version_id && existing.dataset_id === payload.dataset_id;
      return [{ id: existing.id, status: existing.status, same_inputs: sameInputs }];
    }
    const id = payload.run_id || uid('run');
    const run = {
      id,
      organization_id: organizationId,
      idempotency_key: payload.idempotency_key,
      policy_version: payload.policy_version_id,
      dataset_id: payload.dataset_id,
      status: 'queued',
      total_rows: payload.total_rows,
      processed_rows: 0,
      eligible_count: 0,
      retry_count: 0,
      inject_failure: payload.inject_failure ? 1 : 0,
      error_code: null,
      completed_at: null,
      created_at: now(),
    };
    this.runs.set(id, run);
    const shardSize = Math.ceil(payload.total_rows / SHARD_COUNT);
    for (let shardIndex = 0; shardIndex < SHARD_COUNT; shardIndex += 1) {
      const rowStart = shardIndex * shardSize;
      const rowEnd = Math.min(payload.total_rows, rowStart + shardSize);
      if (rowStart >= rowEnd) break;
      this.jobs.push({
        id: uid('job'),
        run_id: id,
        shard_index: shardIndex,
        row_start: rowStart,
        row_end: rowEnd,
        status: 'queued',
        attempts: 0,
        checkpoint: rowStart,
        heartbeat_at: null,
        last_error: null,
        created_at: now(),
      });
    }
    return [{ id, status: 'queued', same_inputs: null }];
  },

  'simulation-get'(payload, principal) {
    const run = this.runs.get(payload.run_id);
    if (!run) return [];
    this.assertTenant(principal, run.organization_id);
    return [this.summaryFor(run)];
  },

  'simulation-results'(payload, principal) {
    const run = this.runs.get(payload.run_id);
    if (!run) return [];
    this.assertTenant(principal, run.organization_id);
    return [...this.results.values()]
      .filter((result) => result.run_id === payload.run_id)
      .sort((a, b) => a.applicant_id.localeCompare(b.applicant_id))
      .map((result) => ({
        applicant_id: result.applicant_id,
        decision: result.decision,
        reason_codes_json: result.reason_codes_json,
        trace_json: result.trace_json,
        country: result.country,
      }));
  },

  'trace-get'(payload, principal) {
    const run = this.runs.get(payload.run_id);
    if (!run) return [];
    this.assertTenant(principal, run.organization_id);
    const result = this.results.get(`${payload.run_id}:${payload.applicant_id}`);
    return result ? [{ trace_json: result.trace_json }] : [];
  },

  'worker-claim-job'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'worker claim requires the service role');
    const claimable = this.jobs
      .filter((job) => ['queued', 'retrying'].includes(job.status))
      .filter((job) => {
        const run = this.runs.get(job.run_id);
        return run && !['completed', 'failed', 'cancelled'].includes(run.status);
      })
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.shard_index - b.shard_index);
    const job = claimable[0];
    if (!job) return [];
    job.status = 'running';
    job.attempts += 1;
    job.heartbeat_at = now();
    const run = this.runs.get(job.run_id);
    if (run && !['completed', 'failed', 'cancelled', 'running'].includes(run.status)) run.status = 'running';
    return [{
      id: job.id,
      run_id: job.run_id,
      organization_id: run.organization_id,
      policy_version: run.policy_version,
      dataset_id: run.dataset_id,
      inject_failure: run.inject_failure,
      total_rows: run.total_rows,
      shard_index: job.shard_index,
      row_start: job.row_start,
      row_end: job.row_end,
      checkpoint: job.checkpoint,
      attempts: job.attempts,
      status: job.status,
    }];
  },

  'worker-save-checkpoint'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'checkpoint requires the service role');
    const job = this.jobs.find((candidate) => candidate.id === payload.job_id);
    if (job) {
      job.checkpoint = payload.checkpoint;
      job.heartbeat_at = now();
    }
    const metrics = this.runMetrics(payload.run_id);
    const run = this.runs.get(payload.run_id);
    if (run) {
      run.processed_rows = metrics.processed;
      run.eligible_count = metrics.eligible;
    }
    return [{ processed_rows: metrics.processed, eligible_count: metrics.eligible }];
  },

  'worker-insert-result'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'insert requires the service role');
    const key = `${payload.run_id}:${payload.applicant_key}`;
    const existing = this.results.get(key);
    if (existing) {
      return [{ trace_hash: existing.trace_hash, trace_matches: existing.trace_hash === payload.trace_hash }];
    }
    this.results.set(key, {
      run_id: payload.run_id,
      applicant_id: payload.applicant_key,
      decision: payload.decision,
      eligible: payload.eligible,
      reason_codes_json: payload.reason_codes_json,
      trace_json: payload.trace_json,
      trace_hash: payload.trace_hash,
      country: payload.country,
    });
    return [{ trace_hash: payload.trace_hash, trace_matches: null }];
  },

  'worker-complete-job'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'complete requires the service role');
    const job = this.jobs.find((candidate) => candidate.id === payload.job_id);
    const run = this.runs.get(payload.run_id);
    if (!job || !run) return [];
    if (payload.status === 'completed') {
      job.status = 'completed';
      if (payload.checkpoint != null) job.checkpoint = payload.checkpoint;
      job.last_error = null;
    } else if (payload.status === 'retrying') {
      job.status = 'retrying';
      job.last_error = payload.last_error;
      run.status = 'retrying';
      run.retry_count += 1;
    } else if (payload.status === 'failed') {
      job.status = 'failed';
      job.last_error = payload.last_error;
      run.status = 'failed';
      run.error_code = payload.error_code || 'WORKER_FAILED';
      run.error_message = payload.last_error;
    }
    job.heartbeat_at = now();
    return [{ id: job.id, status: job.status }];
  },

  'worker-aggregate-run'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'aggregate requires the service role');
    const runJobs = this.jobs.filter((job) => job.run_id === payload.run_id);
    if (runJobs.length === 0 || !runJobs.every((job) => job.status === 'completed')) return [{ pending: true }];
    const metrics = this.runMetrics(payload.run_id);
    const run = this.runs.get(payload.run_id);
    if (run) {
      run.status = 'completed';
      run.processed_rows = metrics.processed;
      run.eligible_count = metrics.eligible;
      run.completed_at = now();
    }
    return [{ pending: false, status: 'completed', processed_rows: metrics.processed, eligible_count: metrics.eligible }];
  },

  'reconcile-stale-jobs'(payload, principal) {
    if (principal.role !== 'service_worker') throw new ApiError(403, 'reconcile requires the service role');
    const stale = this.jobs.filter((job) => job.status === 'running' && job.heartbeat_at && job.heartbeat_at < payload.stale_before);
    let requeued = 0;
    let failed = 0;
    for (const job of stale) {
      const run = this.runs.get(job.run_id);
      if (job.attempts >= payload.max_attempts) {
        job.status = 'failed';
        job.last_error = 'Stale job exceeded retry limit.';
        if (run) {
          run.status = 'failed';
          run.error_code = 'JOB_STALE';
        }
        failed += 1;
      } else {
        job.status = 'retrying';
        job.last_error = 'Recovered stale job.';
        if (run) {
          run.status = 'retrying';
          run.retry_count += 1;
        }
        requeued += 1;
      }
    }
    return [{ checked: stale.length, requeued, failed }];
  },

  'evaluate-published'(payload, principal) {
    const organizationId = principal.role === 'service_worker' ? payload.organization_id : this.orgFor(principal, payload);
    const record = this.policies.get(`${organizationId}:${payload.version || '2-fixed'}`);
    if (!record || record.status !== 'published') return [];
    return [{ policy_json: record.policy_json, content_hash: record.content_hash, organization_id: organizationId, status: 'published' }];
  },

  'webhook-ingest'(payload) {
    const key = `${payload.organization_id}:${payload.provider}:${payload.external_event_id}`;
    const existing = this.webhooks.get(key);
    if (existing) {
      return [{ status: 'duplicate', payload_matches: existing.payload_hash === payload.payload_hash }];
    }
    this.webhooks.set(key, { payload_hash: payload.payload_hash, trace_hash: payload.trace_hash, created_at: now() });
    return [{ status: 'inserted', payload_matches: null }];
  },

  'audit-append'(payload, principal) {
    const organizationId = this.orgFor(principal, payload) || payload.organization_id;
    this.auditSeq += 1;
    this.audit.push({
      id: this.auditSeq,
      organization_id: organizationId,
      actor_id: payload.actor_id || null,
      correlation_id: payload.correlation_id || null,
      type: payload.action,
      resource: payload.resource_type,
      resource_id: payload.resource_id,
      meta: payload.metadata_json ? JSON.parse(payload.metadata_json) : {},
      created_at: now(),
    });
    return [{ id: this.auditSeq }];
  },

  'audit-list'(payload, principal) {
    const organizationId = this.orgFor(principal, payload);
    const limit = Math.max(1, Math.min(Number(payload.limit) || 50, 100));
    return this.audit
      .filter((event) => event.organization_id === organizationId)
      .slice(-limit)
      .reverse();
  },
};
