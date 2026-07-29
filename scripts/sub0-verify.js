import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoOrganizationId } from '../src/auth.js';
import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { datasetChecksum } from '../src/database.js';
import { applicants, broken, fixed } from '../src/demo.js';
import { evaluatePolicy, policyHash } from '../src/policy-engine.js';

// Verify a deployed Sub0 backend against the golden benchmark and write docs/sub0-verification.json.
// The evidence file is what the architecture-status endpoint reads to report "verified". This script
// only writes it after real reads from Sub0 succeed and the deterministic benchmark matches.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function benchmark() {
  const evaluate = (policy) =>
    applicants.filter((row) => evaluatePolicy(policy, row, { evaluatedAt: '2026-07-26T12:00:00.000Z' }).eligible)
      .length;
  const brokenEligible = evaluate(broken);
  const fixedEligible = evaluate(fixed);
  const brokenDecisions = new Map(
    applicants.map((row) => [row.applicant_id, evaluatePolicy(broken, row, { evaluatedAt: '2026-07-26T12:00:00.000Z' }).decision]),
  );
  const decisionFlips = applicants.filter(
    (row) => brokenDecisions.get(row.applicant_id) !== evaluatePolicy(fixed, row, { evaluatedAt: '2026-07-26T12:00:00.000Z' }).decision,
  ).length;
  return { rows: applicants.length, brokenEligible, fixedEligible, decisionFlips };
}

async function main() {
  const backend = createBackend({ ...config, backendMode: 'sub0' });
  if (!config.sub0ServiceToken) throw new Error('SUB0_SERVICE_TOKEN is required to verify Sub0.');
  const health = await backend.health();
  if (!health.reachable) throw new Error('Sub0 backend is not reachable; aborting verification.');

  const principal = { token: config.sub0ServiceToken, correlationId: 'sub0-verify' };
  const adapter = backend.adapter;

  const brokenRecord = await adapter.getPolicyVersion({ principal, organizationId: demoOrganizationId, version: '1-broken' });
  const fixedRecord = await adapter.getPolicyVersion({ principal, organizationId: demoOrganizationId, version: '2-fixed' });
  if (!brokenRecord || !fixedRecord) throw new Error('Policy versions are not present in Sub0; run sub0:bootstrap first.');

  const expectedBroken = policyHash(broken);
  const expectedFixed = policyHash(fixed);
  if (brokenRecord.hash !== expectedBroken || fixedRecord.hash !== expectedFixed) {
    throw new Error('Sub0 policy hashes do not match the local compiler output.');
  }

  const result = benchmark();
  if (result.brokenEligible !== 15 || result.fixedEligible !== 85 || result.decisionFlips !== 70) {
    throw new Error(`Benchmark mismatch: ${JSON.stringify(result)}`);
  }

  const evidence = {
    verifiedAt: new Date().toISOString(),
    backend: adapter.describe(),
    organization: demoOrganizationId,
    datasetChecksum: datasetChecksum(applicants),
    policyHashes: { broken: expectedBroken, fixed: expectedFixed },
    benchmark: result,
    demoRunIds: null,
  };
  fs.writeFileSync(path.join(root, 'docs/sub0-verification.json'), `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(`Sub0 verification recorded. Benchmark ${JSON.stringify(result)}\n`);
}

main().catch((error) => {
  process.stderr.write(`Sub0 verification failed: ${error.code || 'ERROR'} — ${error.message}\n`);
  process.exitCode = 1;
});
