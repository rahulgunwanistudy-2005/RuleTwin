import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/csv.js';
import { compare, evaluatePolicy } from '../src/policy-engine.js';
import { validateApplicants } from '../src/validation.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const applicants = validateApplicants(
  parseCsv(fs.readFileSync(path.join(root, 'data/applicants.csv'), 'utf8')),
);
const broken = JSON.parse(fs.readFileSync(path.join(root, 'data/broken_policy.json'), 'utf8'));
const fixed = JSON.parse(fs.readFileSync(path.join(root, 'data/fixed_policy.json'), 'utf8'));
const options = { evaluatedAt: '2026-07-26T12:00:00.000Z' };
const left = applicants.map((applicant) => evaluatePolicy(broken, applicant, options));
const right = applicants.map((applicant) => evaluatePolicy(fixed, applicant, options));
const result = {
  rows: applicants.length,
  brokenEligible: left.filter((item) => item.eligible).length,
  fixedEligible: right.filter((item) => item.eligible).length,
  decisionFlips: compare(left, right).decisionFlips,
};

if (
  result.rows !== 300 ||
  result.brokenEligible !== 15 ||
  result.fixedEligible !== 85 ||
  result.decisionFlips !== 70
) {
  throw new Error(`Golden benchmark mismatch: ${JSON.stringify(result)}`);
}
process.stdout.write(`${JSON.stringify(result, null, 2)}
`);
