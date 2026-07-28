import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCsv } from '../src/csv.js';
import { validateApplicants } from '../src/validation.js';

test('CSV parser supports escaped quotes and typed values', () => {
  const rows = parseCsv('name,age,active,notes\nAlice,24,true,"A ""quoted"" note"\n');
  assert.deepEqual(rows, [{ name: 'Alice', age: 24, active: true, notes: 'A "quoted" note' }]);
});

test('CSV parser rejects duplicate headers, mismatched rows, and unclosed quotes', () => {
  assert.throws(() => parseCsv('id,id\n1,2\n'), /headers must be unique/i);
  assert.throws(() => parseCsv('id,name\n1\n'), /contains 1 columns; expected 2/i);
  assert.throws(() => parseCsv('id,name\n1,"broken\n'), /unclosed quoted field/i);
});

test('dataset validation rejects duplicate applicant identifiers', () => {
  const applicant = {
    applicant_id: 'DUPLICATE',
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
  assert.throws(() => validateApplicants([applicant, structuredClone(applicant)]), /identifiers must be unique/i);
});


test('applicant validation strips fixture-only and unknown fields from snapshots', () => {
  const applicant = {
    applicant_id: 'SANITIZED',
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
    expected_outcome: 'eligible',
  };
  const [validated] = validateApplicants([applicant]);
  assert.equal('expected_outcome' in validated, false);
  assert.equal(Object.keys(validated).length, 13);
});
