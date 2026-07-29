import { HttpError, invariant } from '../errors.js';
import { datasetChecksum } from '../database.js';
import { now, uid } from '../utils.js';

// Adapter over the local SQLite reference DB. Development and deterministic unit tests only.
// It is never labelled as Sub0 and is never selected when BACKEND_MODE=sub0. It is the ONLY
// production module besides src/database.js that is permitted to touch SQLite; the HTTP routes,
// worker, realtime, and scripts all call the domain contract, never the raw DB.
export class LocalReferenceAdapter {
  constructor(db) {
    this.db = db;
    this.mode = 'local-reference';
  }

  // Exposed only so the module-level `db` export (used by the local api tests) keeps working.
  // Nothing in the route/worker layer reads this; they use the contract methods below.
  get database() {
    return this.db;
  }

  describe() {
    return {
      mode: 'local-reference',
      authoritativeStore: 'sqlite (node:sqlite, experimental)',
      labelledAsSub0: false,
      note: 'Local reference backend. Not a Sub0 deployment.',
    };
  }

  async health() {
    return { reachable: true, ...this.db.health() };
  }

  // — tenancy / seed —

  async ensureOrganization({ id, name }) {
    this.db.ensureOrganization(id, name);
    return { id, created: true };
  }

  async ensureProgram({ id = uid('program'), slug }) {
    // The local reference schema is single-program; programs are implicit.
    return { id, slug, created: false, note: 'local-reference has no programs table' };
  }

  async upsertPolicyVersion({ organizationId, version, status, contentHash, policy }) {
    const existing = this.db.getPolicy(organizationId, version);
    if (existing) return { version, created: false, contentHash: existing.hash };
    this.db.seedPolicy(organizationId, version, status, contentHash, policy);
    return { version, created: true, contentHash };
  }

  // — workspace bootstrap —

  async getWorkspaceBootstrap({ principal }) {
    const organizationId = principal.organizationId;
    return {
      policies: {
        '1-broken': this.db.getPolicy(organizationId, '1-broken'),
        '2-fixed': this.db.getPolicy(organizationId, '2-fixed'),
      },
      seedRuns: {
        broken: this.db.summary(organizationId, 'seed-broken'),
        fixed: this.db.summary(organizationId, 'seed-fixed'),
      },
      seedResults: {
        broken: this.db.results('seed-broken'),
        fixed: this.db.results('seed-fixed'),
      },
      datasets: this.db.listDatasets(organizationId),
      published: this.db.listPolicies(organizationId),
      audit: this.db.audits(organizationId),
    };
  }

  // — policies —

  async getPolicyVersion({ organizationId, version }) {
    return this.db.getPolicy(organizationId, version);
  }

  async listPolicyVersions({ organizationId }) {
    return this.db.listPolicies(organizationId);
  }

  async savePolicyDraft({ organizationId, version, policy, contentHash, expectedRevision }) {
    return this.db.saveDraft(organizationId, version, policy, contentHash, expectedRevision);
  }

  async publishPolicy({ organizationId, version, expectedHash }) {
    return this.db.publishPolicy(organizationId, version, expectedHash);
  }

  // — datasets —

  async registerDataset({ organizationId, name, rows, checksum, preferredId }) {
    const dataset = this.db.saveDataset(organizationId, name, rows, checksum || datasetChecksum(rows), preferredId);
    return {
      id: dataset.id,
      name: dataset.name,
      checksum: dataset.checksum,
      rowCount: dataset.row_count,
      created_at: dataset.created_at,
      duplicate: Boolean(dataset.duplicate),
    };
  }

  async getDataset({ organizationId, datasetId }) {
    const dataset = this.db.getDataset(organizationId, datasetId);
    if (!dataset) return null;
    return { id: dataset.id, name: dataset.name, checksum: dataset.checksum, rowCount: dataset.row_count };
  }

  async getDatasetSnapshot({ organizationId, datasetId }) {
    const dataset = this.db.getDataset(organizationId, datasetId);
    return dataset ? { rows: dataset.rows } : null;
  }

  async listDatasets({ organizationId }) {
    return this.db.listDatasets(organizationId);
  }

  // — simulations —

  async createSimulation({ organizationId, idempotencyKey, version, datasetId, totalRows, injectFailure, runId }) {
    const existing = this.db.runByKey(organizationId, idempotencyKey);
    if (existing) {
      invariant(
        existing.policy_version === version && existing.dataset_id === datasetId,
        409,
        'IDEMPOTENCY_CONFLICT',
        'This idempotency key was already used with different simulation parameters.',
      );
      return { id: existing.id, status: existing.status, duplicate: true };
    }
    const run = this.db.createRun({
      id: runId || uid('run'),
      organizationId,
      idempotencyKey,
      policyVersion: version,
      datasetId,
      totalRows,
      injectFailure,
      createdAt: now(),
    });
    return { id: run.id, status: run.status, duplicate: false };
  }

  async getSimulation({ organizationId, runId }) {
    return this.db.summary(organizationId, runId);
  }

  async getSimulationResults({ runId }) {
    return this.db.results(runId);
  }

  async getDecisionTrace({ organizationId, runId, applicantId }) {
    return this.db.trace(organizationId, runId, applicantId);
  }

  async getActiveRunCount({ organizationId }) {
    return this.db.activeRunCount(organizationId);
  }

  async getRunForRealtime({ runId }) {
    const run = this.db.runByIdAnyOrganization(runId);
    return run ? { id: run.id, organization_id: run.organization_id, status: run.status } : null;
  }

  // — worker durable state —

  async claimJob() {
    const job = this.db.nextQueuedJob();
    if (!job) return null;
    const run = this.db.runByIdAnyOrganization(job.run_id);
    if (run && !['completed', 'failed', 'cancelled', 'running'].includes(run.status)) {
      this.db.updateRun(job.run_id, { status: 'running', updated_at: now() });
    }
    return job;
  }

  async getRunExecutionContext({ organizationId, version, datasetId }) {
    const policy = this.db.getPolicy(organizationId, version);
    const dataset = this.db.getDataset(organizationId, datasetId);
    return {
      policy: policy ? policy.policy : null,
      contentHash: policy ? policy.hash : null,
      rows: dataset ? dataset.rows : null,
    };
  }

  async saveCheckpoint({ runId, jobId, checkpoint }) {
    const timestamp = now();
    this.db.updateJob(jobId, { checkpoint, heartbeat_at: timestamp, updated_at: timestamp });
    const metrics = this.db.resultMetrics(runId);
    const processed = metrics.processed || 0;
    const eligible = metrics.eligible || 0;
    this.db.updateRun(runId, { processed_rows: processed, eligible_count: eligible, updated_at: timestamp });
    return { processed, eligible };
  }

  async insertResult({ runId, applicant, evaluation }) {
    try {
      const inserted = this.db.insertResultOnce(runId, applicant, evaluation);
      return { inserted };
    } catch (error) {
      return normalizeConflict(error);
    }
  }

  async completeJob({ runId, jobId, patch }) {
    const timestamp = now();
    if (patch.status === 'completed') {
      this.db.updateJob(jobId, {
        status: 'completed',
        checkpoint: patch.checkpoint,
        heartbeat_at: timestamp,
        last_error: null,
        updated_at: timestamp,
      });
    } else if (patch.status === 'retrying') {
      this.db.updateJob(jobId, { status: 'retrying', last_error: patch.last_error, heartbeat_at: timestamp, updated_at: timestamp });
      const run = this.db.runByIdAnyOrganization(runId);
      this.db.updateRun(runId, { status: 'retrying', retry_count: (run?.retry_count || 0) + 1, updated_at: timestamp });
    } else if (patch.status === 'failed') {
      this.db.updateJob(jobId, { status: 'failed', last_error: patch.last_error, heartbeat_at: timestamp, updated_at: timestamp });
      this.db.updateRun(runId, {
        status: 'failed',
        error_code: patch.error_code || 'WORKER_FAILED',
        error_message: patch.last_error,
        updated_at: timestamp,
      });
    }
    return this.db.jobsForRun(runId).find((job) => job.id === jobId);
  }

  async aggregateRun({ runId }) {
    const jobs = this.db.jobsForRun(runId);
    if (jobs.length === 0 || !jobs.every((job) => job.status === 'completed')) return { pending: true };
    const results = this.db.results(runId);
    const eligible = results.filter((result) => result.decision === 'eligible').length;
    const timestamp = now();
    this.db.updateRun(runId, {
      status: 'completed',
      processed_rows: results.length,
      eligible_count: eligible,
      updated_at: timestamp,
      completed_at: timestamp,
    });
    return { pending: false, status: 'completed', processed: results.length, eligible };
  }

  async reconcileStaleJobs({ staleBeforeIso, maxAttempts }) {
    return this.db.reconcileStaleJobs(staleBeforeIso, maxAttempts);
  }

  // — published evaluation / webhooks / audit —

  async resolvePublishedPolicy({ organizationId, version }) {
    const record = this.db.getPolicy(organizationId, version);
    if (!record) return null;
    return {
      policy: record.policy,
      hash: record.hash,
      status: record.status,
      organizationId,
      version: record.version,
    };
  }

  async recordEvaluation({ organizationId, actorId, correlationId, evaluation, source }) {
    this.db.audit(organizationId, actorId, correlationId, 'evaluation.completed', 'evaluation', evaluation.traceHash, {
      decision: evaluation.decision,
      source,
    });
    return { recorded: true };
  }

  async recordWebhookEvent({ organizationId, provider, eventId, payloadHash, evaluation }) {
    try {
      return this.db.saveWebhook(organizationId, provider, eventId, payloadHash, evaluation);
    } catch (error) {
      return normalizeConflict(error);
    }
  }

  async appendAudit({ organizationId, actorId, correlationId, action, resourceType, resourceId, metadata }) {
    this.db.audit(organizationId, actorId, correlationId, action, resourceType, resourceId, metadata || {});
    return { appended: true };
  }

  async listAudit({ organizationId, limit }) {
    return this.db.audits(organizationId, limit);
  }

  // — demo reset —

  async resetDemo({ organizationId, actorId, correlationId, seeder }) {
    // The route injects the contract-based seeder so reset uses the same seed path as startup.
    this.db.resetDemo(organizationId);
    if (typeof seeder === 'function') await seeder();
    void actorId;
    void correlationId;
    return { status: 'reset' };
  }
}

// Guard used by the demo-reset seeder so a bad reset raises a structured error rather than a
// silent partial state.
export function assertReset(condition, message) {
  if (!condition) throw new HttpError(500, 'RESET_FAILED', message);
}

// Normalize the local SQLite backend's internal conflict codes onto the canonical, backend-neutral
// public RuleTwin contract codes. This guarantees that an equivalent idempotency conflict produces
// exactly the same public status + error code in local-reference mode as it does in sub0 mode — and
// that no backend-specific error name (SQLite/DB-internal) is ever exposed through an HTTP response.
const CANONICAL_CONFLICT_CODES = Object.freeze({
  RESULT_IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  WEBHOOK_IDEMPOTENCY_CONFLICT: 'WEBHOOK_EVENT_CONFLICT',
});

function normalizeConflict(error) {
  const canonical = error instanceof HttpError ? CANONICAL_CONFLICT_CODES[error.code] : undefined;
  if (canonical) throw new HttpError(error.status, canonical, error.message, error.details);
  throw error;
}
