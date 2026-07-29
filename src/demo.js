import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoOrganizationId } from './auth.js';
import { parseCsv } from './csv.js';
import { datasetChecksum } from './database.js';
import { evaluatePolicy, policyHash } from './policy-engine.js';
import { validateApplicants } from './validation.js';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const applicants = validateApplicants(
  parseCsv(fs.readFileSync(path.join(root, 'data/applicants.csv'), 'utf8')),
);
export const broken = JSON.parse(fs.readFileSync(path.join(root, 'data/broken_policy.json'), 'utf8'));
export const fixed = JSON.parse(fs.readFileSync(path.join(root, 'data/fixed_policy.json'), 'utf8'));
export const policies = { '1-broken': broken, '2-fixed': fixed };
export const demoDatasetId = 'dataset_demo_300';
export const demoProgramId = 'program_demo';

const SEED_EVALUATED_AT = '2026-07-26T12:00:00.000Z';

// Seed the demo workspace ENTIRELY through the backend contract, so the identical seed path
// works against the local-reference (SQLite) backend, the in-memory Sub0 emulator, and — when
// bootstrapped — a live Sub0 project. No adapter-specific calls are made here.
export async function seedWorkspace(backend, { actorId = 'system', correlationId = 'seed' } = {}) {
  const organizationId = demoOrganizationId;
  await backend.ensureOrganization({ id: organizationId, name: 'RuleTwin Demo Organization' });
  await backend.ensureProgram({ id: demoProgramId, slug: 'west-africa-creator-launch', name: 'West Africa Creator Launch' });
  await backend.upsertPolicyVersion({
    organizationId,
    programId: demoProgramId,
    version: '1-broken',
    status: 'draft',
    contentHash: policyHash(broken),
    policy: broken,
  });
  await backend.upsertPolicyVersion({
    organizationId,
    programId: demoProgramId,
    version: '2-fixed',
    status: 'valid',
    contentHash: policyHash(fixed),
    policy: fixed,
  });
  await backend.registerDataset({
    organizationId,
    name: '300 synthetic West Africa applicants',
    rows: applicants,
    checksum: datasetChecksum(applicants),
    preferredId: demoDatasetId,
  });

  const brokenRun = await seedCompletedRun(backend, organizationId, 'seed-broken', '1-broken', broken, true);
  const fixedRun = await seedCompletedRun(backend, organizationId, 'seed-fixed', '2-fixed', fixed, false);

  await backend.appendAudit({
    organizationId,
    actorId,
    correlationId,
    action: 'workspace.seeded',
    resourceType: 'workspace',
    resourceId: 'demo',
    metadata: { rows: applicants.length },
  });

  const brokenResults = new Map(
    (await backend.getSimulationResults({ organizationId, runId: 'seed-broken' })).map((row) => [row.applicantId, row.decision]),
  );
  const fixedResults = await backend.getSimulationResults({ organizationId, runId: 'seed-fixed' });
  const decisionFlips = fixedResults.filter((row) => brokenResults.get(row.applicantId) !== row.decision).length;

  return {
    rows: applicants.length,
    brokenEligible: brokenRun.eligible,
    fixedEligible: fixedRun.eligible,
    decisionFlips,
  };
}

// Build a pre-completed seed run through the contract: create the run + shards, insert every
// applicant result (insert-once), complete each shard, and aggregate. The same deterministic
// evaluator that powers live simulations produces these results, so the benchmark is real.
async function seedCompletedRun(backend, organizationId, runId, version, policy, injectFailure) {
  await backend.createSimulation({
    organizationId,
    idempotencyKey: runId,
    version,
    datasetId: demoDatasetId,
    totalRows: applicants.length,
    injectFailure,
    runId,
  });

  let eligible = 0;
  for (const applicant of applicants) {
    const evaluation = evaluatePolicy(policy, applicant, { evaluatedAt: SEED_EVALUATED_AT });
    await backend.insertResult({ serviceContext: {}, runId, applicant, evaluation });
    if (evaluation.eligible) eligible += 1;
  }

  const summary = await backend.getSimulation({ organizationId, runId });
  for (const job of summary.jobs) {
    await backend.completeJob({
      serviceContext: {},
      runId,
      jobId: job.id,
      patch: { status: 'completed', checkpoint: job.row_end ?? job.checkpoint },
    });
  }
  await backend.aggregateRun({ serviceContext: {}, runId, organizationId });
  return { eligible };
}
