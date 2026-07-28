import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/csv.js';
import { compare, compilePolicy, evaluatePolicy, policyHash } from '../src/policy-engine.js';
import { validateApplicants } from '../src/validation.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const applicants = loadApplicants();
const broken = loadJson('data/broken_policy.json');
const fixed = loadJson('data/fixed_policy.json');
const evaluatedAt = '2026-07-26T12:00:00.000Z';

test('broken policy exposes the two expected geographic scope findings', () => {
  const result = compilePolicy(broken);
  assert.equal(result.valid, true);
  assert.equal(result.publishable, false);
  assert.deepEqual(
    result.findings.map((finding) => finding.code).sort(),
    ['ATTRIBUTE_COVERAGE_MISMATCH', 'UNSCOPED_GEOGRAPHIC_CONSTRAINT'],
  );
});

test('fixed policy is valid and publishable', () => {
  const result = compilePolicy(fixed);
  assert.equal(result.valid, true);
  assert.equal(result.publishable, true);
  assert.deepEqual(result.findings, []);
});

test('golden benchmark remains 15 / 85 / 70', () => {
  const left = applicants.map((applicant) => evaluatePolicy(broken, applicant, { evaluatedAt }));
  const right = applicants.map((applicant) => evaluatePolicy(fixed, applicant, { evaluatedAt }));
  assert.equal(left.filter((result) => result.eligible).length, 15);
  assert.equal(right.filter((result) => result.eligible).length, 85);
  assert.equal(compare(left, right).decisionFlips, 70);
});

test('evaluation and trace hashes are deterministic for a fixed execution contract', () => {
  const applicant = applicants[0];
  const options = { evaluatedAt, referenceSnapshot: 'reference-v1' };
  const first = evaluatePolicy(fixed, applicant, options);
  const second = evaluatePolicy(fixed, structuredClone(applicant), options);
  assert.deepEqual(second, first);
});

test('canonical policy hash ignores presentation-only fixture metadata', () => {
  const copy = structuredClone(fixed);
  copy.editor = { zoom: 2 };
  copy.metadata = { editor_positions: { node: { x: 10, y: 20 } } };
  copy.expected_static_findings = ['DISPLAY_ONLY'];
  assert.equal(policyHash(copy), policyHash(fixed));
});

test('compiler rejects unsupported fields, operators, missing reasons, and impossible ranges', () => {
  const invalid = structuredClone(fixed);
  invalid.logic.all.push({ field: 'private_score', op: 'magic', value: 1 });
  invalid.logic.all.push({ field: 'age', op: 'gte', value: 21 });
  invalid.logic.all.push({ field: 'age', op: 'between_inclusive', value: [30, 18], reason: 'BAD_RANGE' });
  const result = compilePolicy(invalid);
  const codes = result.findings.map((finding) => finding.code);
  assert.equal(result.valid, false);
  assert.ok(codes.includes('UNKNOWN_FIELD'));
  assert.ok(codes.includes('UNSUPPORTED_OPERATOR'));
  assert.ok(codes.includes('MISSING_EXPLANATION'));
  assert.ok(codes.includes('IMPOSSIBLE_RANGE'));
});

test('compiler detects a contradictory path', () => {
  const invalid = structuredClone(fixed);
  invalid.logic.all.push({ field: 'age', op: 'gte', value: 50, reason: 'TOO_YOUNG' });
  invalid.logic.all.push({ field: 'age', op: 'lte', value: 20, reason: 'TOO_OLD' });
  const result = compilePolicy(invalid);
  assert.ok(result.findings.some((finding) => finding.code === 'CONTRADICTORY_PATH'));
});

test('inclusive numeric and OR evidence boundaries are correct', () => {
  const applicant = {
    applicant_id: 'BOUNDARY',
    age: 18,
    country: 'Ghana',
    region: 'Greater Accra',
    status: 'student',
    monthly_household_income_usd: 350,
    has_portfolio: false,
    experience_months: 6,
    prior_program_winner: false,
    identity_verified: true,
    application_complete: true,
    recommendation_count: 1,
    consent_to_processing: true,
  };
  assert.equal(evaluatePolicy(fixed, applicant, { evaluatedAt }).eligible, true);
  applicant.experience_months = 5;
  const failed = evaluatePolicy(fixed, applicant, { evaluatedAt });
  assert.equal(failed.eligible, false);
  assert.ok(failed.reasons.includes('INSUFFICIENT_EVIDENCE'));
});

function loadJson(relative) {
  return JSON.parse(fs.readFileSync(path.join(root, relative), 'utf8'));
}

function loadApplicants() {
  return validateApplicants(parseCsv(fs.readFileSync(path.join(root, 'data/applicants.csv'), 'utf8')));
}
