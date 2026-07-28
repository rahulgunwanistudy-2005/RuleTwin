import { HttpError } from '../errors.js';
import { hash, now, uid } from '../utils.js';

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

// Authoritative adapter backed by a deployed Sub0 project. Selected only when BACKEND_MODE=sub0.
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
      { id: input.id, slug: input.slug, name: input.name, description: input.description || '' },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    return firstRow(body) || { id: input.id, slug: input.slug, created: false };
  }

  async upsertPolicyVersion(input) {
    const body = await this.client.call(
      'policy-version-ensure',
      {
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

  async getPolicyVersion({ principal, version, policyVersionId }) {
    const body = await this.client.call(
      'policy-version-get',
      { version, policy_version_id: policyVersionId },
      { ...this.#ctx(principal), idempotent: true },
    );
    return firstRow(body);
  }

  async registerDataset(input) {
    const body = await this.client.call(
      'dataset-register',
      {
        name: input.name,
        checksum: input.checksum,
        row_count: input.rowCount,
        schema_version: input.schemaVersion || '1',
        storage_url: input.storageUrl,
      },
      { ...this.#ctx(input.principal), idempotent: true },
    );
    const row = firstRow(body) || {};
    return {
      id: row.id,
      checksum: row.checksum,
      rowCount: row.row_count,
      duplicate: row.inserted === false || row.inserted === 0,
    };
  }

  async createSimulation(input) {
    const inputHash = input.inputHash || hash({ v: input.version, d: input.datasetId });
    const body = await this.client.call(
      'simulation-create',
      {
        program_id: input.programId,
        policy_version_id: input.policyVersionId,
        dataset_id: input.datasetId,
        idempotency_key: input.idempotencyKey,
        input_hash: inputHash,
        total_rows: input.totalRows,
        realtime_uid: input.realtimeUid || uid('rt'),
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

  async getSimulation({ principal, runId }) {
    const body = await this.client.call('simulation-get', { run_id: runId }, {
      ...this.#ctx(principal),
      idempotent: true,
    });
    return body;
  }

  async claimJob({ principal } = {}) {
    const body = await this.client.call('worker-claim-job', {}, {
      ...this.#ctx(principal),
      idempotent: true,
    });
    return firstRow(body);
  }

  async saveCheckpoint({ principal, jobId, checkpoint }) {
    const body = await this.client.call(
      'worker-save-checkpoint',
      { job_id: jobId, checkpoint },
      { ...this.#ctx(principal), idempotent: true },
    );
    return firstRow(body);
  }

  async insertResult({ principal, runId, applicant, evaluation }) {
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
      },
      { ...this.#ctx(principal), idempotent: true },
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

  async completeJob({ principal, jobId, patch }) {
    const body = await this.client.call(
      'worker-complete-job',
      { job_id: jobId, status: patch.status, checkpoint: patch.checkpoint, last_error: patch.last_error || null },
      { ...this.#ctx(principal), idempotent: true },
    );
    return firstRow(body);
  }

  async aggregateRun({ principal, runId }) {
    const body = await this.client.call('worker-aggregate-run', { run_id: runId }, {
      ...this.#ctx(principal),
      idempotent: true,
    });
    return firstRow(body);
  }

  async resolvePublishedPolicy({ endpointSlug, apiKeyHash, correlationId }) {
    const body = await this.client.call(
      'evaluate-published',
      { endpoint_slug: endpointSlug, api_key_hash: apiKeyHash },
      { correlationId, idempotent: true },
    );
    const row = firstRow(body);
    if (!row || !row.policy_json) {
      throw new HttpError(401, 'AUTH_REQUIRED', 'A valid API key and active endpoint are required.');
    }
    return { policyJson: row.policy_json, contentHash: row.content_hash, organizationId: row.organization_id };
  }

  async recordWebhookEvent({ organizationId, provider, eventId, payloadHash, correlationId }) {
    const body = await this.client.call(
      'webhook-ingest',
      {
        organization_id: organizationId,
        provider,
        external_event_id: eventId,
        payload_hash: payloadHash,
      },
      { correlationId },
    );
    const row = firstRow(body) || {};
    if (row.payload_matches === false) {
      throw new HttpError(409, 'WEBHOOK_EVENT_CONFLICT', 'This event ID was already used with a different payload.');
    }
    return { duplicate: row.status === 'duplicate' || row.payload_matches === true, event: row };
  }

  async appendAudit({ principal, organizationId, action, resourceType, resourceId, correlationId, metadata }) {
    const body = await this.client.call(
      'audit-append',
      {
        action,
        resource_type: resourceType,
        resource_id: resourceId,
        correlation_id: correlationId || null,
        metadata_json: metadata ? JSON.stringify(metadata) : null,
      },
      this.#ctx({ ...principal, correlationId }),
    );
    return { appended: Boolean(firstRow(body)) };
  }
}

export { firstRow, rows };
