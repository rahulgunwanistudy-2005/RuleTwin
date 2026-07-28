import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, invariant } from './errors.js';
import { hash, now, uid } from './utils.js';

const RUN_UPDATE_COLUMNS = new Set([
  'status',
  'processed_rows',
  'eligible_count',
  'retry_count',
  'updated_at',
  'completed_at',
  'error_code',
  'error_message',
]);
const JOB_UPDATE_COLUMNS = new Set([
  'status',
  'attempts',
  'checkpoint',
  'heartbeat_at',
  'last_error',
  'updated_at',
]);

export class DB {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL;');
    this.db.exec('PRAGMA foreign_keys=ON;');
    this.db.exec('PRAGMA busy_timeout=5000;');
    this.migrate();
  }

  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);
    const current = this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()?.version || 0;
    if (current < 1) this.applyMigration1();
  }

  applyMigration1() {
    this.transaction(() => {
      this.db.exec(`
        CREATE TABLE organizations (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          created_at TEXT NOT NULL
        );

        CREATE TABLE policies (
          organization_id TEXT NOT NULL,
          version TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('draft','valid','published','archived')),
          revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
          hash TEXT NOT NULL,
          json TEXT NOT NULL,
          published_at TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY(organization_id, version),
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE TABLE datasets (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          name TEXT NOT NULL,
          checksum TEXT NOT NULL,
          row_count INTEGER NOT NULL CHECK(row_count > 0),
          rows_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(organization_id, checksum),
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE TABLE runs (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          policy_version TEXT NOT NULL,
          dataset_id TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('queued','running','retrying','aggregating','completed','failed','cancelled')),
          total_rows INTEGER NOT NULL CHECK(total_rows > 0),
          processed_rows INTEGER NOT NULL DEFAULT 0 CHECK(processed_rows >= 0),
          eligible_count INTEGER NOT NULL DEFAULT 0 CHECK(eligible_count >= 0),
          retry_count INTEGER NOT NULL DEFAULT 0 CHECK(retry_count >= 0),
          inject_failure INTEGER NOT NULL DEFAULT 0 CHECK(inject_failure IN (0,1)),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          completed_at TEXT,
          error_code TEXT,
          error_message TEXT,
          UNIQUE(organization_id, idempotency_key),
          FOREIGN KEY(organization_id, policy_version) REFERENCES policies(organization_id, version),
          FOREIGN KEY(dataset_id) REFERENCES datasets(id)
        );

        CREATE TABLE jobs (
          id TEXT PRIMARY KEY,
          run_id TEXT NOT NULL,
          shard_index INTEGER NOT NULL CHECK(shard_index >= 0),
          row_start INTEGER NOT NULL CHECK(row_start >= 0),
          row_end INTEGER NOT NULL CHECK(row_end > row_start),
          status TEXT NOT NULL CHECK(status IN ('queued','running','retrying','completed','failed')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0),
          checkpoint INTEGER NOT NULL,
          heartbeat_at TEXT,
          last_error TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(run_id, shard_index),
          FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
        );

        CREATE TABLE results (
          run_id TEXT NOT NULL,
          applicant_id TEXT NOT NULL,
          decision TEXT NOT NULL CHECK(decision IN ('eligible','ineligible','manual_review')),
          reason TEXT NOT NULL,
          reasons TEXT NOT NULL,
          trace TEXT NOT NULL,
          hash TEXT NOT NULL,
          country TEXT NOT NULL,
          PRIMARY KEY(run_id, applicant_id),
          FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
        );

        CREATE TABLE webhooks (
          organization_id TEXT NOT NULL,
          provider TEXT NOT NULL,
          event_id TEXT NOT NULL,
          payload_hash TEXT NOT NULL,
          evaluation TEXT NOT NULL,
          created_at TEXT NOT NULL,
          PRIMARY KEY(organization_id, provider, event_id),
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE TABLE audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          organization_id TEXT NOT NULL,
          actor_id TEXT,
          correlation_id TEXT,
          type TEXT NOT NULL,
          resource TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          meta TEXT NOT NULL,
          created_at TEXT NOT NULL,
          FOREIGN KEY(organization_id) REFERENCES organizations(id) ON DELETE CASCADE
        );

        CREATE INDEX idx_runs_org_status ON runs(organization_id, status);
        CREATE INDEX idx_jobs_status_heartbeat ON jobs(status, heartbeat_at);
        CREATE INDEX idx_results_run_country ON results(run_id, country);
        CREATE INDEX idx_audit_org_created ON audit(organization_id, created_at DESC);
      `);
      this.db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES(1, ?)').run(now());
    });
  }

  rollbackAll() {
    this.transaction(() => {
      this.db.exec(`
        DROP TABLE IF EXISTS audit;
        DROP TABLE IF EXISTS webhooks;
        DROP TABLE IF EXISTS results;
        DROP TABLE IF EXISTS jobs;
        DROP TABLE IF EXISTS runs;
        DROP TABLE IF EXISTS datasets;
        DROP TABLE IF EXISTS policies;
        DROP TABLE IF EXISTS organizations;
        DROP TABLE IF EXISTS schema_migrations;
      `);
    });
  }

  close() {
    this.db.close();
  }

  transaction(callback) {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = callback();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  ensureOrganization(id, name) {
    this.db
      .prepare('INSERT OR IGNORE INTO organizations(id, name, created_at) VALUES(?, ?, ?)')
      .run(id, name, now());
  }

  resetDemo(organizationId) {
    this.transaction(() => {
      this.db.prepare('DELETE FROM audit WHERE organization_id=?').run(organizationId);
      this.db.prepare('DELETE FROM webhooks WHERE organization_id=?').run(organizationId);
      this.db.prepare('DELETE FROM runs WHERE organization_id=?').run(organizationId);
      this.db.prepare('DELETE FROM datasets WHERE organization_id=?').run(organizationId);
      this.db.prepare('DELETE FROM policies WHERE organization_id=?').run(organizationId);
    });
  }

  seedPolicy(organizationId, version, status, contentHash, policy) {
    const timestamp = now();
    this.db
      .prepare(
        `INSERT INTO policies(
          organization_id, version, status, revision, hash, json, published_at, updated_at
        ) VALUES(?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        organizationId,
        version,
        status,
        contentHash,
        JSON.stringify(policy),
        status === 'published' ? timestamp : null,
        timestamp,
      );
  }

  getPolicy(organizationId, version) {
    const row = this.db
      .prepare('SELECT * FROM policies WHERE organization_id=? AND version=?')
      .get(organizationId, version);
    return row ? { ...row, policy: JSON.parse(row.json) } : null;
  }

  listPolicies(organizationId) {
    return this.db
      .prepare(
        'SELECT version, status, revision, hash, published_at, updated_at FROM policies WHERE organization_id=? ORDER BY version',
      )
      .all(organizationId);
  }

  saveDraft(organizationId, version, policy, contentHash, expectedRevision) {
    return this.transaction(() => {
      const existing = this.getPolicy(organizationId, version);
      invariant(existing, 404, 'POLICY_NOT_FOUND', 'Policy version was not found.');
      invariant(existing.status !== 'published', 403, 'PUBLISHED_VERSION_IMMUTABLE', 'Published versions cannot be edited. Create a new draft.');
      invariant(
        existing.revision === expectedRevision,
        409,
        'POLICY_REVISION_CONFLICT',
        'The policy was changed by another session. Reload before saving.',
        { currentRevision: existing.revision },
      );
      const nextRevision = existing.revision + 1;
      this.db
        .prepare(
          `UPDATE policies
           SET json=?, hash=?, revision=?, status='valid', updated_at=?
           WHERE organization_id=? AND version=?`,
        )
        .run(JSON.stringify(policy), contentHash, nextRevision, now(), organizationId, version);
      return this.getPolicy(organizationId, version);
    });
  }

  publishPolicy(organizationId, version, expectedHash) {
    return this.transaction(() => {
      const existing = this.getPolicy(organizationId, version);
      invariant(existing, 404, 'POLICY_NOT_FOUND', 'Policy version was not found.');
      if (existing.status === 'published') {
        invariant(existing.hash === expectedHash, 409, 'PUBLISHED_HASH_CONFLICT', 'Published version hash does not match.');
        return existing;
      }
      invariant(existing.hash === expectedHash, 409, 'POLICY_HASH_CONFLICT', 'Policy changed after validation. Compile again before publishing.');
      const timestamp = now();
      this.db
        .prepare(
          `UPDATE policies SET status='published', published_at=?, updated_at=?
           WHERE organization_id=? AND version=? AND status!='published'`,
        )
        .run(timestamp, timestamp, organizationId, version);
      return this.getPolicy(organizationId, version);
    });
  }

  saveDataset(organizationId, name, rows, checksum, preferredId = undefined) {
    const existing = this.db
      .prepare('SELECT * FROM datasets WHERE organization_id=? AND checksum=?')
      .get(organizationId, checksum);
    if (existing) return { ...existing, rows: JSON.parse(existing.rows_json), duplicate: true };
    const id = preferredId || uid('dataset');
    this.db
      .prepare(
        `INSERT INTO datasets(id, organization_id, name, checksum, row_count, rows_json, created_at)
         VALUES(?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, organizationId, name, checksum, rows.length, JSON.stringify(rows), now());
    return this.getDataset(organizationId, id);
  }

  getDataset(organizationId, id) {
    const row = this.db
      .prepare('SELECT * FROM datasets WHERE organization_id=? AND id=?')
      .get(organizationId, id);
    return row ? { ...row, rows: JSON.parse(row.rows_json) } : null;
  }

  listDatasets(organizationId) {
    return this.db
      .prepare(
        'SELECT id, name, checksum, row_count, created_at FROM datasets WHERE organization_id=? ORDER BY created_at DESC',
      )
      .all(organizationId);
  }

  createRun(run, shardCount = 4) {
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO runs(
            id, organization_id, idempotency_key, policy_version, dataset_id, status, total_rows,
            inject_failure, created_at, updated_at
          ) VALUES(?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)`,
        )
        .run(
          run.id,
          run.organizationId,
          run.idempotencyKey,
          run.policyVersion,
          run.datasetId,
          run.totalRows,
          run.injectFailure ? 1 : 0,
          run.createdAt,
          run.createdAt,
        );

      const shardSize = Math.ceil(run.totalRows / shardCount);
      const statement = this.db.prepare(
        `INSERT INTO jobs(
          id, run_id, shard_index, row_start, row_end, status, attempts, checkpoint, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, 'queued', 0, ?, ?, ?)`,
      );
      for (let shardIndex = 0; shardIndex < shardCount; shardIndex += 1) {
        const rowStart = shardIndex * shardSize;
        const rowEnd = Math.min(run.totalRows, rowStart + shardSize);
        if (rowStart >= rowEnd) break;
        statement.run(
          uid('job'),
          run.id,
          shardIndex,
          rowStart,
          rowEnd,
          rowStart,
          run.createdAt,
          run.createdAt,
        );
      }
    });
    return this.runById(run.organizationId, run.id);
  }

  runById(organizationId, id) {
    return this.db
      .prepare('SELECT * FROM runs WHERE organization_id=? AND id=?')
      .get(organizationId, id);
  }

  runByIdAnyOrganization(id) {
    return this.db.prepare('SELECT * FROM runs WHERE id=?').get(id);
  }

  runByKey(organizationId, idempotencyKey) {
    return this.db
      .prepare('SELECT * FROM runs WHERE organization_id=? AND idempotency_key=?')
      .get(organizationId, idempotencyKey);
  }

  updateRun(id, patch) {
    updateWhitelisted(this.db, 'runs', 'id', id, patch, RUN_UPDATE_COLUMNS);
  }

  nextQueuedJob() {
    return this.transaction(() => {
      const job = this.db
        .prepare(
          `SELECT jobs.*, runs.organization_id, runs.policy_version, runs.dataset_id, runs.inject_failure
           FROM jobs JOIN runs ON runs.id=jobs.run_id
           WHERE jobs.status IN ('queued','retrying')
             AND runs.status NOT IN ('completed','failed','cancelled')
           ORDER BY jobs.created_at, jobs.shard_index
           LIMIT 1`,
        )
        .get();
      if (!job) return null;
      const timestamp = now();
      this.db
        .prepare(
          `UPDATE jobs SET status='running', attempts=attempts+1, heartbeat_at=?, updated_at=?
           WHERE id=? AND status IN ('queued','retrying')`,
        )
        .run(timestamp, timestamp, job.id);
      return this.db
        .prepare(
          `SELECT jobs.*, runs.organization_id, runs.policy_version, runs.dataset_id, runs.inject_failure
           FROM jobs JOIN runs ON runs.id=jobs.run_id WHERE jobs.id=?`,
        )
        .get(job.id);
    });
  }

  updateJob(id, patch) {
    updateWhitelisted(this.db, 'jobs', 'id', id, patch, JOB_UPDATE_COLUMNS);
  }

  jobsForRun(runId) {
    return this.db
      .prepare('SELECT * FROM jobs WHERE run_id=? ORDER BY shard_index')
      .all(runId);
  }

  insertResultOnce(runId, applicant, evaluation) {
    const existing = this.db
      .prepare('SELECT hash FROM results WHERE run_id=? AND applicant_id=?')
      .get(runId, applicant.applicant_id);
    if (existing) {
      invariant(
        existing.hash === evaluation.traceHash,
        409,
        'RESULT_IDEMPOTENCY_CONFLICT',
        'A repeated job produced a different result for the same applicant.',
        { applicantId: applicant.applicant_id },
      );
      return false;
    }
    this.db
      .prepare(
        `INSERT INTO results(
          run_id, applicant_id, decision, reason, reasons, trace, hash, country
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        runId,
        applicant.applicant_id,
        evaluation.decision,
        evaluation.primaryReason,
        JSON.stringify(evaluation.reasons),
        JSON.stringify(evaluation),
        evaluation.traceHash,
        applicant.country,
      );
    return true;
  }

  results(runId) {
    return this.db
      .prepare(
        'SELECT applicant_id, decision, reasons, trace, country FROM results WHERE run_id=? ORDER BY applicant_id',
      )
      .all(runId)
      .map((row) => ({
        applicantId: row.applicant_id,
        decision: row.decision,
        reasons: JSON.parse(row.reasons),
        trace: JSON.parse(row.trace),
        country: row.country,
      }));
  }

  resultMetrics(runId) {
    return this.db
      .prepare("SELECT COUNT(*) AS processed, SUM(CASE WHEN decision='eligible' THEN 1 ELSE 0 END) AS eligible FROM results WHERE run_id=?")
      .get(runId);
  }

  resultCount(runId) {
    return this.resultMetrics(runId)?.processed || 0;
  }

  summary(organizationId, id) {
    const run = this.runById(organizationId, id);
    if (!run) return null;
    const countries = this.db
      .prepare(
        `SELECT country, COUNT(*) AS population,
          SUM(CASE WHEN decision='eligible' THEN 1 ELSE 0 END) AS eligible
         FROM results WHERE run_id=? GROUP BY country ORDER BY country`,
      )
      .all(id);
    const reasons = this.db
      .prepare(
        `SELECT reason, COUNT(*) AS count
         FROM results WHERE run_id=? AND decision='ineligible'
         GROUP BY reason ORDER BY count DESC`,
      )
      .all(id);
    return { ...run, countries, reasons, jobs: this.jobsForRun(id) };
  }

  trace(organizationId, runId, applicantId) {
    const run = this.runById(organizationId, runId);
    if (!run) return null;
    const row = this.db
      .prepare('SELECT trace FROM results WHERE run_id=? AND applicant_id=?')
      .get(runId, applicantId);
    return row ? JSON.parse(row.trace) : null;
  }

  audit(organizationId, actorId, correlationId, type, resource, resourceId, meta = {}) {
    this.db
      .prepare(
        `INSERT INTO audit(
          organization_id, actor_id, correlation_id, type, resource, resource_id, meta, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        organizationId,
        actorId || null,
        correlationId || null,
        type,
        resource,
        resourceId,
        JSON.stringify(meta),
        now(),
      );
  }

  audits(organizationId, limit = 50) {
    const boundedLimit = Math.max(1, Math.min(Number(limit) || 50, 100));
    return this.db
      .prepare(
        `SELECT * FROM audit WHERE organization_id=? ORDER BY id DESC LIMIT ?`,
      )
      .all(organizationId, boundedLimit)
      .map((row) => ({ ...row, meta: JSON.parse(row.meta) }));
  }

  getWebhook(organizationId, provider, eventId) {
    const row = this.db
      .prepare(
        `SELECT payload_hash, evaluation, created_at FROM webhooks
         WHERE organization_id=? AND provider=? AND event_id=?`,
      )
      .get(organizationId, provider, eventId);
    return row ? { ...row, evaluation: JSON.parse(row.evaluation) } : null;
  }

  saveWebhook(organizationId, provider, eventId, payloadHash, evaluation) {
    try {
      this.db
        .prepare(
          `INSERT INTO webhooks(
            organization_id, provider, event_id, payload_hash, evaluation, created_at
          ) VALUES(?, ?, ?, ?, ?, ?)`,
        )
        .run(
          organizationId,
          provider,
          eventId,
          payloadHash,
          JSON.stringify(evaluation),
          now(),
        );
      return { evaluation, duplicate: false };
    } catch (error) {
      if (!String(error.message).includes('UNIQUE constraint failed')) throw error;
      const existing = this.getWebhook(organizationId, provider, eventId);
      invariant(
        existing?.payload_hash === payloadHash,
        409,
        'WEBHOOK_IDEMPOTENCY_CONFLICT',
        'This event ID was already used with a different payload.',
      );
      return { evaluation: existing.evaluation, duplicate: true };
    }
  }

  reconcileStaleJobs(staleBeforeIso, maxAttempts) {
    const stale = this.db
      .prepare(
        `SELECT jobs.*, runs.organization_id
         FROM jobs JOIN runs ON runs.id=jobs.run_id
         WHERE jobs.status='running' AND jobs.heartbeat_at < ?`,
      )
      .all(staleBeforeIso);
    let requeued = 0;
    let failed = 0;
    for (const job of stale) {
      if (job.attempts >= maxAttempts) {
        this.updateJob(job.id, {
          status: 'failed',
          last_error: 'Stale job exceeded retry limit.',
          updated_at: now(),
        });
        this.updateRun(job.run_id, {
          status: 'failed',
          error_code: 'JOB_STALE',
          error_message: 'A simulation shard exceeded its retry limit.',
          updated_at: now(),
        });
        failed += 1;
      } else {
        this.updateJob(job.id, {
          status: 'retrying',
          last_error: 'Recovered stale job.',
          updated_at: now(),
        });
        this.updateRun(job.run_id, {
          status: 'retrying',
          retry_count: this.runByIdAnyOrganization(job.run_id).retry_count + 1,
          updated_at: now(),
        });
        requeued += 1;
      }
    }
    return { checked: stale.length, requeued, failed };
  }

  activeRunCount(organizationId) {
    return this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM runs WHERE organization_id=? AND status IN ('queued','running','retrying','aggregating')",
      )
      .get(organizationId)?.count || 0;
  }

  health() {
    const database = this.db.prepare('SELECT 1 AS ok').get()?.ok === 1;
    const queuedJobs = this.db
      .prepare("SELECT COUNT(*) AS count FROM jobs WHERE status IN ('queued','retrying')")
      .get()?.count;
    const runningJobs = this.db
      .prepare("SELECT COUNT(*) AS count FROM jobs WHERE status='running'")
      .get()?.count;
    return { database, queuedJobs, runningJobs };
  }
}

function updateWhitelisted(database, table, primaryKey, id, patch, allowedColumns) {
  const keys = Object.keys(patch);
  if (keys.length === 0) return;
  for (const key of keys) {
    if (!allowedColumns.has(key)) {
      throw new Error(`Unsafe ${table} update column: ${key}`);
    }
  }
  database
    .prepare(`UPDATE ${table} SET ${keys.map((key) => `${key}=?`).join(', ')} WHERE ${primaryKey}=?`)
    .run(...keys.map((key) => patch[key]), id);
}

export function datasetChecksum(rows) {
  return hash(rows);
}
