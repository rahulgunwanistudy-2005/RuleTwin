import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

// Backend-neutral error-code parity: an equivalent idempotency conflict must produce EXACTLY the
// same public status + canonical error code in local-reference mode and in sub0 mode. No
// backend-specific error name (SQLite/DB-internal) may leak. The HTTP response shape is identical
// by construction because both modes run the same createServer/handleError path — the HTTP-level
// proof lives in tests/api.test.js (local) and tests/sub0-data-plane.test.js (sub0); this file
// pins the code+status equivalence directly and side by side.
process.env.NODE_ENV = 'test';

const { createBackend } = await import('../src/backend/index.js');
const { Sub0Emulator } = await import('../src/backend/sub0-emulator.js');
const { seedWorkspace, demoDatasetId } = await import('../src/demo.js');
const { demoOrganizationId } = await import('../src/auth.js');

const CANONICAL = { idempotency: 'IDEMPOTENCY_CONFLICT', webhook: 'WEBHOOK_EVENT_CONFLICT' };
const serviceContext = { token: 'svc-parity-token-abcdefghij-0123456789' };

function tempDb() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ruletwin-parity-'));
  return { directory, file: path.join(directory, 'parity.db') };
}

async function capture(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return { status: error.status, code: error.code, name: error.name };
  }
}

function newApplicant(id) {
  return {
    applicant_id: id,
    age: 24,
    country: 'Ghana',
    region: 'Greater Accra',
    status: 'recent_graduate',
    monthly_household_income_usd: 280,
    has_portfolio: true,
    experience_months: 3,
    prior_program_winner: false,
    identity_verified: true,
    application_complete: true,
    recommendation_count: 1,
    consent_to_processing: true,
  };
}

const evaluation = {
  decision: 'eligible',
  eligible: true,
  reasons: ['ALL_REQUIREMENTS_MET'],
  primaryReason: 'ALL_REQUIREMENTS_MET',
  traceHash: 'parity-trace',
  policyHash: 'p',
  inputHash: 'i',
};

// Run the three equivalent idempotency-conflict scenarios against one seeded backend and return the
// captured {status, code} for each.
async function conflicts(backend, label) {
  await seedWorkspace(backend);

  // 1) Same idempotency key reused with different simulation parameters.
  const key = `parity-${label}-run`;
  await backend.createSimulation({
    organizationId: demoOrganizationId,
    idempotencyKey: key,
    version: '2-fixed',
    datasetId: demoDatasetId,
    totalRows: 300,
    injectFailure: false,
  });
  const runConflict = await capture(
    backend.createSimulation({
      organizationId: demoOrganizationId,
      idempotencyKey: key,
      version: '1-broken',
      datasetId: demoDatasetId,
      totalRows: 300,
      injectFailure: false,
    }),
  );

  // 2) Divergent result replay for the same (run, applicant).
  const applicant = newApplicant(`PARITY-${label}`);
  await backend.insertResult({ serviceContext, runId: 'seed-fixed', applicant, evaluation });
  const resultConflict = await capture(
    backend.insertResult({ serviceContext, runId: 'seed-fixed', applicant, evaluation: { ...evaluation, traceHash: 'divergent' } }),
  );

  // 3) Same webhook event id reused with a different payload.
  const eventId = `parity-${label}-evt`;
  await backend.recordWebhookEvent({ organizationId: demoOrganizationId, provider: 'demo-form', eventId, payloadHash: 'hash-a', evaluation });
  const webhookConflict = await capture(
    backend.recordWebhookEvent({ organizationId: demoOrganizationId, provider: 'demo-form', eventId, payloadHash: 'hash-b', evaluation }),
  );

  return { runConflict, resultConflict, webhookConflict };
}

test('local-reference and sub0 backends emit identical canonical codes for equivalent idempotency conflicts', async () => {
  const { directory, file } = tempDb();
  const local = createBackend({ backendMode: 'local-reference', databasePath: file });
  const emulator = new Sub0Emulator();
  const sub0 = createBackend(
    { backendMode: 'sub0', sub0BaseUrl: 'https://sub0.parity.local', sub0ServiceToken: serviceContext.token, sub0TimeoutMs: 8000 },
    { fetchImpl: emulator.fetchImpl },
  );

  try {
    const localResult = await conflicts(local, 'local');
    const sub0Result = await conflicts(sub0, 'sub0');

    // Every scenario produced a conflict in both modes.
    for (const key of ['runConflict', 'resultConflict', 'webhookConflict']) {
      assert.ok(localResult[key], `local ${key} must raise a conflict`);
      assert.ok(sub0Result[key], `sub0 ${key} must raise a conflict`);
    }

    // Same-key/different-inputs run: identical canonical code + status in both modes.
    assert.deepEqual(localResult.runConflict, { status: 409, code: CANONICAL.idempotency, name: 'HttpError' });
    assert.deepEqual(sub0Result.runConflict, { status: 409, code: CANONICAL.idempotency, name: 'HttpError' });

    // Divergent result replay: identical canonical code + status in both modes.
    assert.deepEqual(localResult.resultConflict, { status: 409, code: CANONICAL.idempotency, name: 'HttpError' });
    assert.deepEqual(sub0Result.resultConflict, { status: 409, code: CANONICAL.idempotency, name: 'HttpError' });

    // Webhook payload conflict: identical canonical code + status in both modes.
    assert.deepEqual(localResult.webhookConflict, { status: 409, code: CANONICAL.webhook, name: 'HttpError' });
    assert.deepEqual(sub0Result.webhookConflict, { status: 409, code: CANONICAL.webhook, name: 'HttpError' });

    // And the two modes are exactly equal to each other, field for field.
    assert.deepEqual(localResult, sub0Result);
  } finally {
    local.close();
    sub0.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
