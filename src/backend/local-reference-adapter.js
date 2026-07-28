import { datasetChecksum } from '../database.js';
import { now, uid } from '../utils.js';

// Adapter over the local SQLite reference DB. Development and deterministic unit tests only.
// It is never labelled as Sub0 and is never selected when BACKEND_MODE=sub0.
export class LocalReferenceAdapter {
  constructor(db) {
    this.db = db;
    this.mode = 'local-reference';
  }

  // The raw DB is exposed so the existing synchronous HTTP routes keep working unchanged in
  // local-reference mode. In sub0 mode this handle does not exist.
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

  async ensureOrganization({ id, name }) {
    this.db.ensureOrganization(id, name);
    return { id, created: true };
  }

  async ensureProgram({ id = uid('program'), slug }) {
    // The local reference schema has no programs table; the demo is single-program.
    return { id, slug, created: false, note: 'local-reference has no programs table' };
  }

  async upsertPolicyVersion({ organizationId, version, status, contentHash, policy }) {
    const existing = this.db.getPolicy(organizationId, version);
    if (existing) return { version, created: false, contentHash: existing.hash };
    this.db.seedPolicy(organizationId, version, status, contentHash, policy);
    return { version, created: true, contentHash };
  }

  async getPolicyVersion({ organizationId, version }) {
    return this.db.getPolicy(organizationId, version);
  }

  async registerDataset({ organizationId, name, rows, checksum, preferredId }) {
    const dataset = this.db.saveDataset(organizationId, name, rows, checksum || datasetChecksum(rows), preferredId);
    return { id: dataset.id, checksum: dataset.checksum, rowCount: dataset.row_count, duplicate: Boolean(dataset.duplicate) };
  }

  async createSimulation({ organizationId, idempotencyKey, version, datasetId, totalRows, injectFailure, createdAt }) {
    const existing = this.db.runByKey(organizationId, idempotencyKey);
    if (existing) return { id: existing.id, status: existing.status, duplicate: true };
    const run = this.db.createRun({
      id: uid('run'),
      organizationId,
      idempotencyKey,
      policyVersion: version,
      datasetId,
      totalRows,
      injectFailure,
      createdAt: createdAt || now(),
    });
    return { id: run.id, status: run.status, duplicate: false };
  }

  async getSimulation({ organizationId, runId }) {
    return this.db.summary(organizationId, runId);
  }

  async claimJob() {
    return this.db.nextQueuedJob();
  }

  async saveCheckpoint({ jobId, checkpoint }) {
    this.db.updateJob(jobId, { checkpoint, heartbeat_at: now(), updated_at: now() });
    return { jobId, checkpoint };
  }

  async insertResult({ runId, applicant, evaluation }) {
    const inserted = this.db.insertResultOnce(runId, applicant, evaluation);
    return { inserted };
  }

  async completeJob({ jobId, patch }) {
    this.db.updateJob(jobId, { ...patch, updated_at: now() });
    return { jobId, status: patch.status };
  }

  async aggregateRun({ runId, organizationId }) {
    const results = this.db.results(runId);
    const eligible = results.filter((row) => row.decision === 'eligible').length;
    this.db.updateRun(runId, {
      status: 'completed',
      processed_rows: results.length,
      eligible_count: eligible,
      updated_at: now(),
      completed_at: now(),
    });
    return { runId, organizationId, processed: results.length, eligible };
  }

  async resolvePublishedPolicy({ organizationId, version }) {
    const record = this.db.getPolicy(organizationId, version);
    return record && record.status === 'published' ? record : null;
  }

  async recordWebhookEvent({ organizationId, provider, eventId, payloadHash, evaluation }) {
    return this.db.saveWebhook(organizationId, provider, eventId, payloadHash, evaluation);
  }

  async appendAudit({ organizationId, actorId, correlationId, action, resourceType, resourceId, metadata }) {
    this.db.audit(organizationId, actorId, correlationId, action, resourceType, resourceId, metadata || {});
    return { appended: true };
  }
}
