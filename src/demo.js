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

export function seed(db, { actorId = 'system', correlationId = 'seed' } = {}) {
  db.ensureOrganization(demoOrganizationId, 'RuleTwin Demo Organization');
  db.resetDemo(demoOrganizationId);
  db.seedPolicy(demoOrganizationId, '1-broken', 'draft', policyHash(broken), broken);
  db.seedPolicy(demoOrganizationId, '2-fixed', 'valid', policyHash(fixed), fixed);
  db.saveDataset(
    demoOrganizationId,
    '300 synthetic West Africa applicants',
    applicants,
    datasetChecksum(applicants),
    demoDatasetId,
  );
  seedCompletedRun(db, 'seed-broken', 'seed-broken', '1-broken', broken);
  seedCompletedRun(db, 'seed-fixed', 'seed-fixed', '2-fixed', fixed);
  db.audit(demoOrganizationId, actorId, correlationId, 'workspace.seeded', 'workspace', 'demo', {
    rows: applicants.length,
  });

  const brokenRun = db.runById(demoOrganizationId, 'seed-broken');
  const fixedRun = db.runById(demoOrganizationId, 'seed-fixed');
  const brokenResults = new Map(db.results('seed-broken').map((row) => [row.applicantId, row.decision]));
  const decisionFlips = db
    .results('seed-fixed')
    .filter((row) => brokenResults.get(row.applicantId) !== row.decision).length;
  return {
    rows: applicants.length,
    brokenEligible: brokenRun.eligible_count,
    fixedEligible: fixedRun.eligible_count,
    decisionFlips,
  };
}

function seedCompletedRun(db, id, idempotencyKey, policyVersion, policy) {
  const timestamp = '2026-07-26T12:00:00.000Z';
  db.createRun({
    id,
    organizationId: demoOrganizationId,
    idempotencyKey,
    policyVersion,
    datasetId: demoDatasetId,
    totalRows: applicants.length,
    injectFailure: policyVersion === '1-broken',
    createdAt: timestamp,
  });

  let eligible = 0;
  for (const applicant of applicants) {
    const evaluation = evaluatePolicy(policy, applicant, { evaluatedAt: timestamp });
    db.insertResultOnce(id, applicant, evaluation);
    if (evaluation.eligible) eligible += 1;
  }
  for (const job of db.jobsForRun(id)) {
    db.updateJob(job.id, {
      status: 'completed',
      checkpoint: job.row_end,
      attempts: policyVersion === '1-broken' && job.shard_index === 1 ? 2 : 1,
      heartbeat_at: timestamp,
      updated_at: timestamp,
    });
  }
  db.updateRun(id, {
    status: 'completed',
    processed_rows: applicants.length,
    eligible_count: eligible,
    retry_count: policyVersion === '1-broken' ? 1 : 0,
    updated_at: timestamp,
    completed_at: timestamp,
  });
}
