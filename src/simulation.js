import { config } from './config.js';
import { invariant } from './errors.js';
import { evaluatePolicy } from './policy-engine.js';
import { now, sleep } from './utils.js';

// Fixed evaluation timestamp so every seeded/simulated decision is deterministic and the trace
// hash is reproducible across local-reference and Sub0 backends.
const DETERMINISTIC_EVALUATED_AT = '2026-07-26T12:00:00.000Z';

// The simulation worker. It is backend-agnostic: it drives the run/job/result/trace lifecycle
// entirely through the injected backend contract (claimJob, getRunExecutionContext,
// saveCheckpoint, insertResult, completeJob, aggregateRun). In local-reference mode the contract
// is served by SQLite; in sub0 mode it is served by Sub0 ABIs. State is ALWAYS persisted through
// the contract before any realtime event is broadcast.
export class SimulationService {
  constructor(backend, hub, { embedded = config.embeddedWorker, serviceContext } = {}) {
    this.backend = backend;
    this.hub = hub;
    this.embedded = embedded;
    this.serviceContext = serviceContext || {};
    this.busy = false;
    this.delay = config.simulationDelayMs;
  }

  // Route entry point: authorize inputs, create the run + shards through the backend, then kick
  // the embedded worker (local dev) or leave it for the standalone worker (sub0).
  async start(session, request, correlationId) {
    const organizationId = session.organizationId;
    const principal = session;

    const policy = await this.backend.getPolicyVersion({ principal, organizationId, version: request.version });
    invariant(policy, 422, 'POLICY_NOT_FOUND', 'The selected policy version does not exist.');
    invariant(policy.status !== 'archived', 422, 'POLICY_ARCHIVED', 'Archived policies cannot be simulated.');

    const dataset = await this.backend.getDataset({ principal, organizationId, datasetId: request.datasetId });
    invariant(dataset, 422, 'DATASET_NOT_FOUND', 'The selected dataset does not exist.');

    const created = await this.backend.createSimulation({
      principal,
      organizationId,
      idempotencyKey: request.idempotencyKey,
      version: request.version,
      datasetId: request.datasetId,
      totalRows: dataset.rowCount,
      injectFailure: request.injectFailure,
    });

    if (created.duplicate) {
      const summary = await this.backend.getSimulation({ principal, organizationId, runId: created.id });
      return { ...summary, duplicate: true };
    }

    await this.backend.appendAudit({
      organizationId,
      actorId: session.sub,
      correlationId,
      action: 'simulation.queued',
      resourceType: 'simulation',
      resourceId: created.id,
      metadata: { version: request.version, datasetId: request.datasetId },
    });

    const summary = await this.backend.getSimulation({ principal, organizationId, runId: created.id });
    this.emit(created.id, 'run.queued', { total: summary.total_rows });
    if (this.embedded) this.kick();
    return summary;
  }

  kick() {
    queueMicrotask(() => {
      this.processUntilIdle().catch(() => {});
    });
  }

  async processUntilIdle() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (true) {
        const job = await this.backend.claimJob({ serviceContext: this.serviceContext });
        if (!job) break;
        await this.processJob(job);
      }
    } finally {
      this.busy = false;
    }
  }

  async processJob(job) {
    const runId = job.run_id;
    const organizationId = job.organization_id;

    const exec = await this.backend.getRunExecutionContext({
      serviceContext: this.serviceContext,
      organizationId,
      runId,
      version: job.policy_version,
      datasetId: job.dataset_id,
    });
    if (!exec || !exec.policy || !exec.rows) {
      await this.backend.completeJob({
        serviceContext: this.serviceContext,
        runId,
        jobId: job.id,
        patch: { status: 'failed', last_error: 'Policy or dataset was removed before execution.', error_code: 'RUN_INPUT_MISSING' },
      });
      this.emit(runId, 'run.failed', { code: 'RUN_INPUT_MISSING', message: 'Policy or dataset was removed before execution.' });
      return;
    }

    this.emit(runId, 'shard.started', { shard: job.shard_index, attempt: job.attempts });

    try {
      if (job.inject_failure && job.shard_index === 1 && job.attempts === 1) {
        throw new Error('Controlled demo fault: transient worker interruption.');
      }

      for (let index = job.checkpoint; index < job.row_end; index += 1) {
        const applicant = exec.rows[index];
        const evaluation = evaluatePolicy(exec.policy, applicant, { evaluatedAt: DETERMINISTIC_EVALUATED_AT });
        // Persist the authoritative result and checkpoint BEFORE emitting any progress event.
        await this.backend.insertResult({ serviceContext: this.serviceContext, runId, applicant, evaluation });
        const metrics = await this.backend.saveCheckpoint({
          serviceContext: this.serviceContext,
          runId,
          jobId: job.id,
          checkpoint: index + 1,
        });
        if (index % 10 === 0 || index + 1 === job.row_end) {
          this.emit(runId, 'shard.progress', {
            shard: job.shard_index,
            processed: metrics.processed,
            total: job.total_rows ?? exec.rows.length,
            eligible: metrics.eligible,
          });
          await sleep(this.delay);
        }
      }

      await this.backend.completeJob({
        serviceContext: this.serviceContext,
        runId,
        jobId: job.id,
        patch: { status: 'completed', checkpoint: job.row_end },
      });
      this.emit(runId, 'shard.completed', { shard: job.shard_index });
      await this.aggregateIfComplete(job);
    } catch (error) {
      if (job.attempts < config.workerMaxAttempts) {
        await this.backend.completeJob({
          serviceContext: this.serviceContext,
          runId,
          jobId: job.id,
          patch: { status: 'retrying', last_error: error.message },
        });
        this.emit(runId, 'shard.retrying', {
          shard: job.shard_index,
          attempt: job.attempts + 1,
          reason: 'Transient worker interruption — safely recovered',
        });
        await sleep(this.delay * 2);
      } else {
        await this.backend.completeJob({
          serviceContext: this.serviceContext,
          runId,
          jobId: job.id,
          patch: { status: 'failed', last_error: error.message, error_code: 'WORKER_RETRY_EXHAUSTED' },
        });
        this.emit(runId, 'run.failed', { code: 'WORKER_RETRY_EXHAUSTED', message: error.message });
      }
    }
  }

  async aggregateIfComplete(job) {
    const runId = job.run_id;
    const organizationId = job.organization_id;
    const aggregate = await this.backend.aggregateRun({ serviceContext: this.serviceContext, runId, organizationId });
    if (aggregate.pending) return;

    this.emit(runId, 'run.aggregating');
    await sleep(this.delay);
    await this.backend.appendAudit({
      organizationId,
      actorId: 'worker',
      correlationId: `run-${runId}`,
      action: 'simulation.completed',
      resourceType: 'simulation',
      resourceId: runId,
      metadata: { eligible: aggregate.eligible },
    });
    const summary = await this.backend.getSimulation({
      principal: { organizationId, ...this.serviceContext },
      organizationId,
      runId,
    });
    this.emit(runId, 'run.completed', { summary });
  }

  emit(runId, type, details = {}) {
    this.hub.send(runId, { type, runId, at: now(), ...details });
  }
}

export class NullRealtimeHub {
  send() {}
}
