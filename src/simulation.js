import { config } from './config.js';
import { HttpError, invariant } from './errors.js';
import { evaluatePolicy } from './policy-engine.js';
import { now, sleep, uid } from './utils.js';

export class SimulationService {
  constructor(db, hub, { embedded = config.embeddedWorker } = {}) {
    this.db = db;
    this.hub = hub;
    this.embedded = embedded;
    this.busy = false;
    this.delay = config.simulationDelayMs;
  }

  start(session, request, correlationId) {
    const old = this.db.runByKey(session.organizationId, request.idempotencyKey);
    if (old) {
      invariant(
        old.policy_version === request.version && old.dataset_id === request.datasetId,
        409,
        'IDEMPOTENCY_KEY_CONFLICT',
        'This idempotency key was already used with different simulation parameters.',
      );
      return { ...old, duplicate: true };
    }

    const policy = this.db.getPolicy(session.organizationId, request.version);
    invariant(policy, 422, 'POLICY_NOT_FOUND', 'The selected policy version does not exist.');
    invariant(policy.status !== 'archived', 422, 'POLICY_ARCHIVED', 'Archived policies cannot be simulated.');
    const dataset = this.db.getDataset(session.organizationId, request.datasetId);
    invariant(dataset, 422, 'DATASET_NOT_FOUND', 'The selected dataset does not exist.');

    const createdAt = now();
    const run = this.db.createRun({
      id: uid('run'),
      organizationId: session.organizationId,
      idempotencyKey: request.idempotencyKey,
      policyVersion: request.version,
      datasetId: request.datasetId,
      totalRows: dataset.row_count,
      injectFailure: request.injectFailure,
      createdAt,
    });
    this.db.audit(
      session.organizationId,
      session.sub,
      correlationId,
      'simulation.queued',
      'simulation',
      run.id,
      { version: request.version, datasetId: request.datasetId },
    );
    this.emit(run.id, 'run.queued', { total: run.total_rows });
    if (this.embedded) this.kick();
    return run;
  }

  kick() {
    queueMicrotask(() => this.processUntilIdle());
  }

  async processUntilIdle() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (true) {
        const job = this.db.nextQueuedJob();
        if (!job) break;
        await this.processJob(job);
      }
    } finally {
      this.busy = false;
    }
  }

  async processJob(job) {
    const run = this.db.runByIdAnyOrganization(job.run_id);
    if (!run || ['completed', 'failed', 'cancelled'].includes(run.status)) return;
    const policy = this.db.getPolicy(run.organization_id, run.policy_version);
    const dataset = this.db.getDataset(run.organization_id, run.dataset_id);
    if (!policy || !dataset) {
      this.failJob(job, run, 'RUN_INPUT_MISSING', 'Policy or dataset was removed before execution.');
      return;
    }

    this.db.updateRun(run.id, { status: 'running', updated_at: now() });
    this.emit(run.id, 'shard.started', { shard: job.shard_index, attempt: job.attempts });

    try {
      if (run.inject_failure && job.shard_index === 1 && job.attempts === 1) {
        throw new Error('Controlled demo fault: transient worker interruption.');
      }

      for (let index = job.checkpoint; index < job.row_end; index += 1) {
        const applicant = dataset.rows[index];
        const evaluation = evaluatePolicy(policy.policy, applicant, {
          evaluatedAt: '2026-07-26T12:00:00.000Z',
        });
        this.db.insertResultOnce(run.id, applicant, evaluation);
        const metrics = this.db.resultMetrics(run.id);
        const processed = metrics.processed;
        const eligible = metrics.eligible || 0;
        const timestamp = now();
        this.db.updateJob(job.id, {
          checkpoint: index + 1,
          heartbeat_at: timestamp,
          updated_at: timestamp,
        });
        this.db.updateRun(run.id, {
          processed_rows: processed,
          eligible_count: eligible,
          updated_at: timestamp,
        });
        if (index % 10 === 0 || index + 1 === job.row_end) {
          this.emit(run.id, 'shard.progress', {
            shard: job.shard_index,
            processed,
            total: run.total_rows,
            eligible,
          });
          await sleep(this.delay);
        }
      }

      this.db.updateJob(job.id, {
        status: 'completed',
        checkpoint: job.row_end,
        heartbeat_at: now(),
        last_error: null,
        updated_at: now(),
      });
      this.emit(run.id, 'shard.completed', { shard: job.shard_index });
      await this.aggregateIfComplete(run);
    } catch (error) {
      if (job.attempts < config.workerMaxAttempts) {
        const retryCount = run.retry_count + 1;
        this.db.updateJob(job.id, {
          status: 'retrying',
          last_error: error.message,
          heartbeat_at: now(),
          updated_at: now(),
        });
        this.db.updateRun(run.id, {
          status: 'retrying',
          retry_count: retryCount,
          updated_at: now(),
        });
        this.emit(run.id, 'shard.retrying', {
          shard: job.shard_index,
          attempt: job.attempts + 1,
          reason: 'Transient worker interruption — safely recovered',
        });
        await sleep(this.delay * 2);
      } else {
        this.failJob(job, run, 'WORKER_RETRY_EXHAUSTED', error.message);
      }
    }
  }

  async aggregateIfComplete(run) {
    const jobs = this.db.jobsForRun(run.id);
    if (!jobs.every((job) => job.status === 'completed')) return;
    this.db.updateRun(run.id, { status: 'aggregating', updated_at: now() });
    this.emit(run.id, 'run.aggregating');
    await sleep(this.delay);
    const results = this.db.results(run.id);
    const eligible = results.filter((result) => result.decision === 'eligible').length;
    const timestamp = now();
    this.db.updateRun(run.id, {
      status: 'completed',
      processed_rows: results.length,
      eligible_count: eligible,
      updated_at: timestamp,
      completed_at: timestamp,
    });
    this.db.audit(
      run.organization_id,
      'worker',
      `run-${run.id}`,
      'simulation.completed',
      'simulation',
      run.id,
      { eligible, retries: run.retry_count },
    );
    this.emit(run.id, 'run.completed', {
      summary: this.db.summary(run.organization_id, run.id),
    });
  }

  failJob(job, run, code, message) {
    this.db.updateJob(job.id, {
      status: 'failed',
      last_error: message,
      heartbeat_at: now(),
      updated_at: now(),
    });
    this.db.updateRun(run.id, {
      status: 'failed',
      error_code: code,
      error_message: message,
      updated_at: now(),
    });
    this.emit(run.id, 'run.failed', { code, message });
  }

  emit(runId, type, details = {}) {
    this.hub.send(runId, { type, runId, at: now(), ...details });
  }
}

export class NullRealtimeHub {
  send() {}
}
