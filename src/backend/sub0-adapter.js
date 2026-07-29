import { HttpError } from '../errors.js';
import { hash, uid } from '../utils.js';

// Normalize a Sub0 response body into a single row. Sub0 `returnables: ["self_"]` endpoints return
// the actionable result; multi-row selects return an array. Be tolerant of {rows:[...]}, [...], {}.
function firstRow(body) {
  if (Array.isArray(body)) return body[0] || null;
  if (body && Array.isArray(body.rows)) return body.rows[0] || null;
  if (body && Array.isArray(body.data)) return body.data[0] || null;
  return body || null;
}

function rows(body) {
  if (Array.isArray(body)) return body;
  if (body && Array.isArray(body.rows)) return body.rows;
  if (body && Array.isArray(body.data)) return body.data;
  return body ? [body] : [];
}

function parseJson(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

// Authoritative adapter backed by a deployed Sub0 project. Selected only when BACKEND_MODE=sub0.
// It translates every domain contract method into a Sub0 ABI call; the rest of the application
// never sees a raw Sub0 payload. Tenancy always derives from the verified token ($PROTECTED.org),
// never from a client-supplied organization id.
export class Sub0Adapter {
  constructor(client, { serviceToken } = {}) {
    this.client = client;
    this.serviceToken = serviceToken || '';
    this.mode = 'sub0';
  }

  // No SQLite handle exists in Sub0 mode; authoritative state lives in Sub0/PostgreSQL only.
  get database() {
    return null;
  }

  describe() {
    return {
      mode: 'sub0',
      authoritativeStore: 'sub0 (postgresql)',
      labelledAsSub0: true,
      baseUrl: this.client.baseUrl,
    };
  }

  async health() {
    return this.client.health();
  }

  #token(principal) {
    return principal?.token || this.serviceToken;
  }

  #ctx(principal) {
    return { token: this.#token(principal), correlationId: principal?.correlationId };
  }

  #service(serviceContext) {
    return { token: serviceContext?.token || this.serviceToken, correlationId: serviceContext?.correlationId };
  }

  // — tenancy / seed —

  async ensureOrganization(input) {
    const body = await this.client.call(
      'organization-ensure',
      { id: input.id, name: input.name, slug: input.slug },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    return firstRow(body) || { id: input.id, created: false };
  }

  async ensureProgram(input) {
    const body = await this.client.call(
      'program-ensure',
      { id: input.id, slug: input.slug, name: input.name, description: input.description || '', organization_id: input.organizationId },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    return firstRow(body) || { id: input.id, slug: input.slug, created: false };
  }

  async upsertPolicyVersion(input) {
    const body = await this.client.call(
      'policy-version-ensure',
      {
        organization_id: input.organizationId,
        program_id: input.programId,
        version: input.version,
        status: input.status,
        content_hash: input.contentHash,
        policy_json: typeof input.policy === 'string' ? input.policy : JSON.stringify(input.policy),
      },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    return firstRow(body) || { version: input.version, created: false };
  }

  // — workspace bootstrap (composed from granular, individually-authorized reads) —

  async getWorkspaceBootstrap({ principal }) {
    const [broken, fixed, published, datasets, seedBroken, seedFixed, brokenResults, fixedResults, audit] = await Promise.all([
      this.getPolicyVersion({ principal, organizationId: principal.organizationId, version: '1-broken' }),
      this.getPolicyVersion({ principal, organizationId: principal.organizationId, version: '2-fixed' }),
      this.listPolicyVersions({ principal, organizationId: principal.organizationId }),
      this.listDatasets({ principal, organizationId: principal.organizationId }),
      this.getSimulation({ principal, organizationId: principal.organizationId, runId: 'seed-broken' }),
      this.getSimulation({ principal, organizationId: principal.organizationId, runId: 'seed-fixed' }),
      this.getSimulationResults({ principal, organizationId: principal.organizationId, runId: 'seed-broken' }),
      this.getSimulationResults({ principal, organizationId: principal.organizationId, runId: 'seed-fixed' }),
      this.listAudit({ principal, organizationId: principal.organizationId }),
    ]);
    return {
      policies: { '1-broken': broken, '2-fixed': fixed },
      seedRuns: { broken: seedBroken, fixed: seedFixed },
      seedResults: { broken: brokenResults, fixed: fixedResults },
      datasets,
      published,
      audit,
    };
  }

  // — policies —

  async getPolicyVersion({ principal, organizationId, version, policyVersionId }) {
    const body = await this.client.call(
      'policy-version-get',
      { organization_id: organizationId, version, policy_version_id: policyVersionId },
      { ...this.#ctx(principal), idempotent: true },
    );
    const row = firstRow(body);
    if (!row) return null;
    return {
      version: row.version,
      status: row.status,
      revision: row.revision,
      hash: row.content_hash,
      policy: parseJson(row.policy_json),
      updated_at: row.updated_at,
      published_at: row.published_at,
    };
  }

  async listPolicyVersions({ principal, organizationId }) {
    const body = await this.client.call(
      'policy-version-list',
      { organization_id: organizationId },
      { ...this.#ctx(principal), idempotent: true },
    );
    return rows(body).map((row) => ({
      version: row.version,
      status: row.status,
      revision: row.revision,
      hash: row.content_hash,
      published_at: row.published_at,
      updated_at: row.updated_at,
    }));
  }

  async savePolicyDraft({ principal, organizationId, version, policy, contentHash, expectedRevision }) {
    const body = await this.client.call(
      'policy-save-draft',
      {
        organization_id: organizationId,
        version,
        content_hash: contentHash,
        policy_json: JSON.stringify(policy),
        expected_revision: expectedRevision,
      },
      this.#ctx(principal),
    );
    const row = firstRow(body) || {};
    return { version: row.version, status: row.status, revision: row.revision, hash: row.content_hash, updated_at: row.updated_at };
  }

  async publishPolicy({ principal, organizationId, version, expectedHash }) {
    const body = await this.client.call(
      'policy-publish',
      { organization_id: organizationId, version, expected_hash: expectedHash },
      this.#ctx(principal),
    );
    const row = firstRow(body) || {};
    return { version: row.version, status: row.status, hash: row.content_hash, published_at: row.published_at };
  }

  // — datasets —

  async registerDataset(input) {
    const body = await this.client.call(
      'dataset-register',
      {
        organization_id: input.organizationId,
        name: input.name,
        checksum: input.checksum,
        row_count: input.rowCount ?? (input.rows ? input.rows.length : 0),
        schema_version: input.schemaVersion || '1',
        storage_url: input.storageUrl || null,
        // The immutable applicant snapshot is uploaded to the documented dataset-storage boundary;
        // the emulator carries it inline as the object-storage stand-in.
        rows_json: input.rows ? JSON.stringify(input.rows) : null,
        preferred_id: input.preferredId || null,
      },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    const row = firstRow(body) || {};
    return {
      id: row.id,
      name: row.name,
      checksum: row.checksum,
      rowCount: row.row_count,
      created_at: row.created_at,
      duplicate: row.inserted === false || row.inserted === 0,
    };
  }

  async getDataset({ principal, organizationId, datasetId }) {
    const body = await this.client.call(
      'dataset-get',
      { organization_id: organizationId, dataset_id: datasetId },
      { ...this.#ctx(principal), idempotent: true },
    );
    const row = firstRow(body);
    return row ? { id: row.id, name: row.name, checksum: row.checksum, rowCount: row.row_count } : null;
  }

  async getDatasetSnapshot({ serviceContext, principal, organizationId, datasetId }) {
    const body = await this.client.call(
      'dataset-snapshot',
      { organization_id: organizationId, dataset_id: datasetId },
      { ...(serviceContext ? this.#service(serviceContext) : this.#ctx(principal)), idempotent: true },
    );
    const row = firstRow(body);
    return row && row.rows_json ? { rows: parseJson(row.rows_json, []) } : null;
  }

  async listDatasets({ principal, organizationId }) {
    const body = await this.client.call(
      'dataset-list',
      { organization_id: organizationId },
      { ...this.#ctx(principal), idempotent: true },
    );
    return rows(body).map((row) => ({
      id: row.id,
      name: row.name,
      checksum: row.checksum,
      row_count: row.row_count,
      created_at: row.created_at,
    }));
  }

  // — simulations —

  async createSimulation(input) {
    const inputHash = input.inputHash || hash({ v: input.version, d: input.datasetId });
    const body = await this.client.call(
      'simulation-create',
      {
        organization_id: input.organizationId,
        program_id: input.programId || 'program_demo',
        policy_version_id: input.version,
        dataset_id: input.datasetId,
        idempotency_key: input.idempotencyKey,
        input_hash: inputHash,
        total_rows: input.totalRows,
        inject_failure: input.injectFailure ? 1 : 0,
        realtime_uid: input.realtimeUid || uid('rt'),
        run_id: input.runId || null,
      },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    const row = firstRow(body) || {};
    // The conflict-vs-reuse decision: same key + different inputs is a hard conflict.
    if (row.same_inputs === false) {
      throw new HttpError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This idempotency key was already used with different simulation parameters.',
      );
    }
    return { id: row.id, status: row.status, duplicate: row.same_inputs === true };
  }

  async getSimulation({ principal, organizationId, runId }) {
    const body = await this.client.call(
      'simulation-get',
      { run_id: runId, organization_id: organizationId },
      { ...this.#ctx(principal), idempotent: true },
    );
    return firstRow(body);
  }

  async getSimulationResults({ principal, organizationId, runId }) {
    const body = await this.client.call(
      'simulation-results',
      { run_id: runId, organization_id: organizationId },
      { ...this.#ctx(principal), idempotent: true },
    );
    return rows(body).map((row) => ({
      applicantId: row.applicant_id,
      decision: row.decision,
      reasons: parseJson(row.reason_codes_json ?? row.reasons_json, []),
      trace: parseJson(row.trace_json),
      country: row.country,
    }));
  }

  async getDecisionTrace({ principal, organizationId, runId, applicantId }) {
    const body = await this.client.call(
      'trace-get',
      { run_id: runId, applicant_id: applicantId, organization_id: organizationId },
      { ...this.#ctx(principal), idempotent: true },
    );
    const row = firstRow(body);
    return row && row.trace_json ? parseJson(row.trace_json) : null;
  }

  async getActiveRunCount() {
    // Reset is not exposed over the Sub0 data-plane (see resetDemo), so no active-run gate is
    // needed. Returning 0 keeps the shared route logic simple; resetDemo fails closed regardless.
    return 0;
  }

  async getRunForRealtime({ serviceContext, runId }) {
    const body = await this.client.call('simulation-get', { run_id: runId }, { ...this.#service(serviceContext), idempotent: true });
    const row = firstRow(body);
    return row ? { id: row.id, organization_id: row.organization_id, status: row.status } : null;
  }

  // — worker durable state —

  async claimJob({ serviceContext } = {}) {
    const body = await this.client.call('worker-claim-job', {}, { ...this.#service(serviceContext), idempotent: true });
    return firstRow(body);
  }

  async getRunExecutionContext({ serviceContext, organizationId, runId, version, datasetId }) {
    const [policy, snapshot] = await Promise.all([
      this.getPolicyVersion({ principal: { token: this.#service(serviceContext).token }, organizationId, version }),
      this.getDatasetSnapshot({ serviceContext, organizationId, datasetId }),
    ]);
    void runId;
    return { policy: policy ? policy.policy : null, contentHash: policy ? policy.hash : null, rows: snapshot ? snapshot.rows : null };
  }

  async saveCheckpoint({ serviceContext, runId, jobId, checkpoint }) {
    const body = await this.client.call(
      'worker-save-checkpoint',
      { run_id: runId, job_id: jobId, checkpoint },
      { ...this.#service(serviceContext), idempotent: true },
    );
    const row = firstRow(body) || {};
    return { processed: row.processed_rows ?? row.processed ?? 0, eligible: row.eligible_count ?? row.eligible ?? 0 };
  }

  async insertResult({ serviceContext, runId, applicant, evaluation }) {
    const body = await this.client.call(
      'worker-insert-result',
      {
        run_id: runId,
        applicant_key: applicant.applicant_id,
        decision: evaluation.decision,
        eligible: evaluation.eligible,
        reason_codes_json: JSON.stringify(evaluation.reasons || []),
        country: applicant.country,
        input_hash: evaluation.inputHash || hash(applicant),
        policy_hash: evaluation.policyHash || '',
        trace_hash: evaluation.traceHash,
        trace_json: JSON.stringify(evaluation),
      },
      { ...this.#service(serviceContext), idempotent: true },
    );
    const row = firstRow(body) || {};
    // Divergent replay for the same (run, applicant) is a consistency error, not an overwrite.
    if (row.trace_matches === false) {
      throw new HttpError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'A repeated job produced a different result for the same applicant.',
        { applicantId: applicant.applicant_id },
      );
    }
    return { inserted: row.trace_hash === evaluation.traceHash && row.trace_matches !== true };
  }

  async completeJob({ serviceContext, runId, jobId, patch }) {
    const body = await this.client.call(
      'worker-complete-job',
      {
        run_id: runId,
        job_id: jobId,
        status: patch.status,
        checkpoint: patch.checkpoint ?? null,
        last_error: patch.last_error || null,
        error_code: patch.error_code || null,
      },
      { ...this.#service(serviceContext), idempotent: true },
    );
    return firstRow(body);
  }

  async aggregateRun({ serviceContext, runId }) {
    const body = await this.client.call('worker-aggregate-run', { run_id: runId }, { ...this.#service(serviceContext), idempotent: true });
    const row = firstRow(body) || {};
    return {
      pending: row.pending === true,
      status: row.status,
      processed: row.processed_rows ?? row.processed,
      eligible: row.eligible_count ?? row.eligible,
    };
  }

  async reconcileStaleJobs({ serviceContext, staleBeforeIso, maxAttempts }) {
    const body = await this.client.call(
      'reconcile-stale-jobs',
      { stale_before: staleBeforeIso, max_attempts: maxAttempts },
      { ...this.#service(serviceContext), idempotent: true },
    );
    return firstRow(body) || { checked: 0, requeued: 0, failed: 0 };
  }

  // — published evaluation / webhooks / audit —

  async resolvePublishedPolicy({ organizationId, version, endpointSlug, apiKeyHash, correlationId }) {
    const body = await this.client.call(
      'evaluate-published',
      { endpoint_slug: endpointSlug, api_key_hash: apiKeyHash, organization_id: organizationId, version },
      { token: this.serviceToken, correlationId, idempotent: true },
    );
    const row = firstRow(body);
    if (!row || !row.policy_json) return null;
    return {
      policy: parseJson(row.policy_json),
      hash: row.content_hash,
      status: row.status || 'published',
      organizationId: row.organization_id || organizationId,
      version: version || '2-fixed',
    };
  }

  async recordEvaluation({ organizationId, actorId, correlationId, evaluation, source }) {
    await this.appendAudit({
      organizationId,
      actorId: actorId || 'api-consumer',
      correlationId,
      action: 'evaluation.completed',
      resourceType: 'evaluation',
      resourceId: evaluation.traceHash,
      metadata: { decision: evaluation.decision, source },
    });
    return { recorded: true };
  }

  async recordWebhookEvent({ organizationId, provider, eventId, payloadHash, evaluation, correlationId }) {
    const body = await this.client.call(
      'webhook-ingest',
      {
        organization_id: organizationId,
        provider,
        external_event_id: eventId,
        payload_hash: payloadHash,
        trace_hash: evaluation?.traceHash || null,
      },
      { token: this.serviceToken, correlationId },
    );
    const row = firstRow(body) || {};
    if (row.payload_matches === false) {
      throw new HttpError(409, 'WEBHOOK_EVENT_CONFLICT', 'This event ID was already used with a different payload.');
    }
    return { duplicate: row.status === 'duplicate' || row.payload_matches === true, event: row };
  }

  async appendAudit({ principal, organizationId, actorId, action, resourceType, resourceId, correlationId, metadata }) {
    const body = await this.client.call(
      'audit-append',
      {
        organization_id: organizationId,
        action,
        resource_type: resourceType,
        resource_id: resourceId,
        actor_id: actorId || null,
        correlation_id: correlationId || null,
        metadata_json: metadata ? JSON.stringify(metadata) : null,
      },
      this.#ctx({ ...principal, correlationId, token: principal?.token || this.serviceToken }),
    );
    return { appended: Boolean(firstRow(body)) };
  }

  async listAudit({ principal, organizationId, limit }) {
    const body = await this.client.call(
      'audit-list',
      { organization_id: organizationId, limit: limit || 50 },
      { ...this.#ctx(principal), idempotent: true },
    );
    return rows(body).map((row) => ({
      id: row.id,
      organization_id: row.organization_id,
      actor_id: row.actor_id,
      correlation_id: row.correlation_id,
      type: row.type ?? row.action,
      resource: row.resource ?? row.resource_type,
      resource_id: row.resource_id,
      meta: parseJson(row.meta ?? row.metadata_json, {}),
      created_at: row.created_at,
    }));
  }

  // — demo reset —

  async resetDemo() {
    // A destructive workspace reset is intentionally NOT exposed over the Sub0 data-plane. This
    // fails closed rather than mutating any store (and never touches SQLite in sub0 mode).
    throw new HttpError(
      501,
      'OPERATION_NOT_SUPPORTED',
      'Demo reset is not available over the Sub0 backend. Reset the project through a controlled admin procedure.',
    );
  }
}

export { firstRow, rows };
