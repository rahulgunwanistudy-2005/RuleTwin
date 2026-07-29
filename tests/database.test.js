import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LocalReferenceAdapter } from '../src/backend/local-reference-adapter.js';
import { DB } from '../src/database.js';
import { fixed, seedWorkspace } from '../src/demo.js';
import { evaluatePolicy, policyHash } from '../src/policy-engine.js';

function withDatabase(callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ruletwin-db-'));
  const database = new DB(path.join(directory, 'test.db'));
  try {
    return callback(database);
  } finally {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function withDatabaseAsync(callback) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ruletwin-db-'));
  const database = new DB(path.join(directory, 'test.db'));
  try {
    return await callback(database);
  } finally {
    database.close();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}


test('seed command contract returns the exact demonstration benchmark', async () => {
  await withDatabaseAsync(async (database) => {
    // Seeding runs entirely through the backend contract (the local-reference adapter over this
    // SQLite handle), proving the same seed path used against the Sub0 emulator.
    const adapter = new LocalReferenceAdapter(database);
    assert.deepEqual(await seedWorkspace(adapter, { actorId: 'test', correlationId: 'test-seed' }), {
      rows: 300,
      brokenEligible: 15,
      fixedEligible: 85,
      decisionFlips: 70,
    });
  });
});

test('draft optimistic concurrency and published immutability are database invariants', () => {
  withDatabase((database) => {
    database.ensureOrganization('org', 'Organization');
    database.seedPolicy('org', 'v1', 'valid', policyHash(fixed), { ...fixed, version: 'v1' });
    const current = database.getPolicy('org', 'v1');
    const changed = { ...current.policy, title: 'Changed title' };
    const saved = database.saveDraft('org', 'v1', changed, policyHash(changed), 1);
    assert.equal(saved.revision, 2);
    assert.throws(() => database.saveDraft('org', 'v1', changed, policyHash(changed), 1), /changed by another session/i);
    database.publishPolicy('org', 'v1', saved.hash);
    assert.throws(() => database.saveDraft('org', 'v1', changed, saved.hash, 2), /Published versions cannot be edited/i);
  });
});

test('result inserts are at-least-once safe and detect divergent replay', () => {
  withDatabase((database) => {
    database.ensureOrganization('org', 'Organization');
    const policy = { ...fixed, version: 'v1' };
    database.seedPolicy('org', 'v1', 'valid', policyHash(policy), policy);
    const applicant = {
      applicant_id: 'A',
      age: 24,
      country: 'Ghana',
      region: 'Greater Accra',
      status: 'student',
      monthly_household_income_usd: 200,
      has_portfolio: true,
      experience_months: 0,
      prior_program_winner: false,
      identity_verified: true,
      application_complete: true,
      recommendation_count: 1,
      consent_to_processing: true,
    };
    database.saveDataset('org', 'data', [applicant], 'checksum', 'dataset');
    database.createRun({
      id: 'run',
      organizationId: 'org',
      idempotencyKey: 'idempotency-key',
      policyVersion: 'v1',
      datasetId: 'dataset',
      totalRows: 1,
      injectFailure: false,
      createdAt: '2026-07-26T00:00:00.000Z',
    });
    const evaluation = evaluatePolicy(policy, applicant, { evaluatedAt: '2026-07-26T00:00:00.000Z' });
    assert.equal(database.insertResultOnce('run', applicant, evaluation), true);
    assert.equal(database.insertResultOnce('run', applicant, evaluation), false);
    assert.throws(
      () => database.insertResultOnce('run', applicant, { ...evaluation, traceHash: 'different' }),
      /different result/i,
    );
  });
});

test('webhook event uniqueness is atomic and payload-aware', () => {
  withDatabase((database) => {
    database.ensureOrganization('org', 'Organization');
    const evaluation = { decision: 'eligible', traceHash: 'trace' };
    assert.equal(database.saveWebhook('org', 'provider', 'event', 'payload-1', evaluation).duplicate, false);
    assert.equal(database.saveWebhook('org', 'provider', 'event', 'payload-1', evaluation).duplicate, true);
    assert.throws(
      () => database.saveWebhook('org', 'provider', 'event', 'payload-2', evaluation),
      /different payload/i,
    );
  });
});


test('active run counting protects destructive demo resets', () => {
  withDatabase((database) => {
    database.ensureOrganization('org', 'Organization');
    const policy = { ...fixed, version: 'v1' };
    database.seedPolicy('org', 'v1', 'valid', policyHash(policy), policy);
    const applicant = {
      applicant_id: 'ACTIVE',
      age: 24,
      country: 'Ghana',
      region: 'Greater Accra',
      status: 'student',
      monthly_household_income_usd: 200,
      has_portfolio: true,
      experience_months: 0,
      prior_program_winner: false,
      identity_verified: true,
      application_complete: true,
      recommendation_count: 1,
      consent_to_processing: true,
    };
    database.saveDataset('org', 'data', [applicant], 'active-checksum', 'active-dataset');
    database.createRun({
      id: 'active-run',
      organizationId: 'org',
      idempotencyKey: 'active-run-key',
      policyVersion: 'v1',
      datasetId: 'active-dataset',
      totalRows: 1,
      injectFailure: false,
      createdAt: '2026-07-26T00:00:00.000Z',
    });
    assert.equal(database.activeRunCount('org'), 1);
    database.updateRun('active-run', { status: 'completed', updated_at: '2026-07-26T00:00:01.000Z' });
    assert.equal(database.activeRunCount('org'), 0);
  });
});
