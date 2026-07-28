import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  REQUIRED_ABIS,
  REQUIRED_MODELS,
  REQUIRED_UNIQUE_INDEXES,
  validateSub0Directory,
} from '../src/backend/sub0-contract.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sub0Dir = path.join(root, 'sub0');

test('sub0 contract validates: models, ABIs, indexes, policies, no placeholders', () => {
  const result = validateSub0Directory(sub0Dir);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.summary.models, REQUIRED_MODELS.length);
  assert.ok(result.summary.abis >= REQUIRED_ABIS.length);
});

test('every required model file exists and parses as a flat field map', () => {
  for (const model of REQUIRED_MODELS) {
    const file = path.join(sub0Dir, 'models', `${model}.json`);
    assert.ok(fs.existsSync(file), `missing model ${model}`);
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const primaryKeys = Object.values(parsed).filter((field) => field.primary_key === true);
    assert.equal(primaryKeys.length, 1, `${model} must have exactly one primary key`);
  }
});

test('every required ABI resource is defined', () => {
  const resources = new Set(
    fs
      .readdirSync(path.join(sub0Dir, 'abi'))
      .filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(fs.readFileSync(path.join(sub0Dir, 'abi', name), 'utf8')).resource),
  );
  for (const required of REQUIRED_ABIS) assert.ok(resources.has(required), `missing ABI ${required}`);
});

test('unique-index migration declares every idempotency/dedup constraint', () => {
  const sql = fs.readFileSync(path.join(sub0Dir, 'migrations', '001_unique_indexes.sql'), 'utf8');
  for (const index of REQUIRED_UNIQUE_INDEXES) assert.ok(sql.includes(index), `missing index ${index}`);
});

test('access-control policy defines all five roles and enforced invariants', () => {
  const access = JSON.parse(fs.readFileSync(path.join(sub0Dir, 'policies', 'access-control.json'), 'utf8'));
  for (const role of ['owner', 'reviewer', 'auditor', 'api_consumer', 'service_worker']) {
    assert.ok(access.roles[role], `missing role ${role}`);
  }
  assert.ok(access.enforced_invariants.length >= 5);
});

test('published policy immutability and owner-only publish are enforced in ABIs', () => {
  const save = fs.readFileSync(path.join(sub0Dir, 'abi', 'policy-save-draft.json'), 'utf8');
  assert.match(save, /status <> 'published'/);
  const publish = fs.readFileSync(path.join(sub0Dir, 'abi', 'policy-publish.json'), 'utf8');
  assert.match(publish, /= 'owner'/);
});

test('worker job claim is a single atomic FOR UPDATE SKIP LOCKED statement', () => {
  const claim = fs.readFileSync(path.join(sub0Dir, 'abi', 'worker-claim-job.json'), 'utf8');
  assert.match(claim, /FOR UPDATE SKIP LOCKED/);
  assert.match(claim, /'service_worker'/);
});

test('the invalid legacy sub0 files were removed', () => {
  assert.equal(fs.existsSync(path.join(sub0Dir, 'policies', 'tenant-policies.json')), false);
  assert.equal(fs.existsSync(path.join(sub0Dir, 'abi', 'create-simulation.json')), false);
});
