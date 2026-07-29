import { demoOrganizationId } from '../src/auth.js';
import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { datasetChecksum } from '../src/database.js';
import { applicants, broken, fixed } from '../src/demo.js';
import { policyHash } from '../src/policy-engine.js';

// Idempotent bootstrap of the RuleTwin demo workspace into a deployed Sub0 backend.
// Safe to rerun: all writes use ON CONFLICT upserts keyed by stable identifiers.
// Never prints secrets. Fails closed if Sub0 is unconfigured or unreachable.

const PROGRAM_ID = 'program_waclf';
const PROGRAM_SLUG = 'west-africa-creator-launch';

async function main() {
  const backend = createBackend({ ...config, backendMode: 'sub0' });
  if (!config.sub0ServiceToken) {
    throw new Error('SUB0_SERVICE_TOKEN is required to bootstrap protected Sub0 endpoints.');
  }
  const health = await backend.health();
  if (!health.reachable) throw new Error('Sub0 backend is not reachable; aborting bootstrap.');

  const principal = { token: config.sub0ServiceToken, correlationId: 'sub0-bootstrap' };
  const adapter = backend.adapter;
  const brokenHash = policyHash(broken);
  const fixedHash = policyHash(fixed);
  const checksum = datasetChecksum(applicants);

  const org = await adapter.ensureOrganization({
    principal,
    id: demoOrganizationId,
    name: 'RuleTwin Demo Organization',
    slug: 'ruletwin-demo',
  });
  const program = await adapter.ensureProgram({
    principal,
    id: PROGRAM_ID,
    organizationId: demoOrganizationId,
    slug: PROGRAM_SLUG,
    name: 'West Africa Creator Launch Fellowship',
    description: 'Seeded demonstration program for the RuleTwin policy compiler.',
  });
  const brokenVersion = await adapter.upsertPolicyVersion({
    principal,
    organizationId: demoOrganizationId,
    programId: PROGRAM_ID,
    version: '1-broken',
    status: 'draft',
    contentHash: brokenHash,
    policy: broken,
  });
  const fixedVersion = await adapter.upsertPolicyVersion({
    principal,
    organizationId: demoOrganizationId,
    programId: PROGRAM_ID,
    version: '2-fixed',
    status: 'valid',
    contentHash: fixedHash,
    policy: fixed,
  });
  const dataset = await adapter.registerDataset({
    principal,
    organizationId: demoOrganizationId,
    name: '300 synthetic West Africa applicants',
    rowCount: applicants.length,
    checksum,
    schemaVersion: '1',
    storageUrl: config.sub0DatasetStorageUrl,
  });
  await adapter.appendAudit({
    principal,
    organizationId: demoOrganizationId,
    action: 'workspace.bootstrapped',
    resourceType: 'workspace',
    resourceId: 'demo',
    correlationId: 'sub0-bootstrap',
    metadata: { rows: applicants.length },
  });

  // Evidence summary — hashes and checksums only, never secrets.
  process.stdout.write(
    `${JSON.stringify(
      {
        organization: org.id || demoOrganizationId,
        program: program.slug || PROGRAM_SLUG,
        policyVersions: [
          { version: '1-broken', contentHash: brokenHash, created: brokenVersion.created },
          { version: '2-fixed', contentHash: fixedHash, created: fixedVersion.created },
        ],
        dataset: { checksum, rowCount: applicants.length, duplicate: dataset.duplicate },
      },
      null,
      2,
    )}\n`,
  );
}

main().catch((error) => {
  process.stderr.write(`Sub0 bootstrap failed: ${error.code || 'ERROR'} — ${error.message}\n`);
  process.exitCode = 1;
});
