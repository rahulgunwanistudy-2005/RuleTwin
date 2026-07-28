import { config } from './config.js';
import { HttpError, invariant } from './errors.js';

const ALLOWED_STATUSES = new Set(['student', 'recent_graduate', 'unemployed', 'employed']);
const REQUIRED_APPLICANT_FIELDS = [
  'applicant_id',
  'age',
  'country',
  'region',
  'status',
  'monthly_household_income_usd',
  'has_portfolio',
  'experience_months',
  'prior_program_winner',
  'identity_verified',
  'application_complete',
  'recommendation_count',
  'consent_to_processing',
];

export function validateApplicant(input, path = 'applicant') {
  invariant(input && typeof input === 'object' && !Array.isArray(input), 422, 'INVALID_APPLICANT', `${path} must be an object.`);
  const missing = REQUIRED_APPLICANT_FIELDS.filter((field) => !(field in input));
  invariant(missing.length === 0, 422, 'APPLICANT_FIELDS_MISSING', `${path} is missing required fields.`, { missing });

  stringField(input, 'applicant_id', path, { max: 128, pattern: /^[A-Za-z0-9._:-]+$/ });
  numberField(input, 'age', path, { integer: true, min: 0, max: 120 });
  stringField(input, 'country', path, { max: 80 });
  stringField(input, 'region', path, { max: 120 });
  stringField(input, 'status', path, { max: 40 });
  invariant(ALLOWED_STATUSES.has(input.status), 422, 'INVALID_APPLICANT_STATUS', `${path}.status is not supported.`);
  numberField(input, 'monthly_household_income_usd', path, { min: 0, max: 10_000_000 });
  booleanField(input, 'has_portfolio', path);
  numberField(input, 'experience_months', path, { integer: true, min: 0, max: 1_200 });
  booleanField(input, 'prior_program_winner', path);
  booleanField(input, 'identity_verified', path);
  booleanField(input, 'application_complete', path);
  numberField(input, 'recommendation_count', path, { integer: true, min: 0, max: 100 });
  booleanField(input, 'consent_to_processing', path);

  return Object.fromEntries(REQUIRED_APPLICANT_FIELDS.map((field) => [field, input[field]]));
}

export function validateApplicants(rows) {
  invariant(Array.isArray(rows), 422, 'INVALID_DATASET', 'Dataset must be an array of applicants.');
  invariant(rows.length > 0, 422, 'DATASET_EMPTY', 'Dataset must contain at least one applicant.');
  invariant(rows.length <= 10_000, 413, 'DATASET_TOO_LARGE', 'Dataset may contain at most 10,000 applicants.');
  const seen = new Set();
  return rows.map((row, index) => {
    const applicant = validateApplicant(row, `rows[${index}]`);
    invariant(!seen.has(applicant.applicant_id), 422, 'DUPLICATE_APPLICANT_ID', 'Applicant identifiers must be unique.', {
      applicantId: applicant.applicant_id,
    });
    seen.add(applicant.applicant_id);
    return applicant;
  });
}

export function validateSimulationRequest(body) {
  invariant(body && typeof body === 'object', 400, 'INVALID_REQUEST', 'Request body must be an object.');
  stringField(body, 'version', 'request', { max: 80, pattern: /^[A-Za-z0-9._:-]+$/ });
  stringField(body, 'datasetId', 'request', { max: 128, pattern: /^[A-Za-z0-9._:-]+$/ });
  stringField(body, 'idempotencyKey', 'request', { min: 8, max: 128, pattern: /^[A-Za-z0-9._:-]+$/ });
  if ('injectFailure' in body) booleanField(body, 'injectFailure', 'request');
  return {
    version: body.version,
    datasetId: body.datasetId,
    idempotencyKey: body.idempotencyKey,
    injectFailure: body.injectFailure === true,
  };
}

export function validatePolicyDocument(policy) {
  invariant(policy && typeof policy === 'object' && !Array.isArray(policy), 422, 'INVALID_POLICY', 'Policy must be an object.');
  stringField(policy, 'version', 'policy', { max: 80 });
  invariant(policy.logic && typeof policy.logic === 'object', 422, 'POLICY_LOGIC_REQUIRED', 'Policy must contain executable logic.');
  const serialized = JSON.stringify(policy);
  invariant(serialized.length <= config.maxJsonBytes, 413, 'POLICY_TOO_LARGE', 'Policy document is too large.');
  return structuredClone(policy);
}

export function validateEventId(value) {
  invariant(typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value), 400, 'INVALID_EVENT_ID', 'Event ID is invalid.');
  return value;
}

export function validateWebhookTimestamp(value, toleranceSeconds = 300) {
  invariant(typeof value === 'string' && /^\d{10,13}$/.test(value), 400, 'INVALID_WEBHOOK_TIMESTAMP', 'Webhook timestamp is invalid.');
  const numeric = Number(value);
  const milliseconds = value.length === 13 ? numeric : numeric * 1_000;
  invariant(Math.abs(Date.now() - milliseconds) <= toleranceSeconds * 1_000, 401, 'WEBHOOK_TIMESTAMP_EXPIRED', 'Webhook timestamp is outside the allowed replay window.');
  return String(value);
}

function stringField(object, field, path, { min = 1, max, pattern } = {}) {
  const value = object[field];
  invariant(typeof value === 'string', 422, 'INVALID_FIELD_TYPE', `${path}.${field} must be a string.`);
  invariant(value.length >= min && (max === undefined || value.length <= max), 422, 'INVALID_FIELD_LENGTH', `${path}.${field} has an invalid length.`);
  if (pattern) invariant(pattern.test(value), 422, 'INVALID_FIELD_FORMAT', `${path}.${field} has an invalid format.`);
}

function numberField(object, field, path, { integer = false, min, max } = {}) {
  const value = object[field];
  invariant(typeof value === 'number' && Number.isFinite(value), 422, 'INVALID_FIELD_TYPE', `${path}.${field} must be a finite number.`);
  if (integer) invariant(Number.isInteger(value), 422, 'INVALID_FIELD_TYPE', `${path}.${field} must be an integer.`);
  if (min !== undefined) invariant(value >= min, 422, 'INVALID_FIELD_RANGE', `${path}.${field} is below the minimum.`);
  if (max !== undefined) invariant(value <= max, 422, 'INVALID_FIELD_RANGE', `${path}.${field} exceeds the maximum.`);
}

function booleanField(object, field, path) {
  invariant(typeof object[field] === 'boolean', 422, 'INVALID_FIELD_TYPE', `${path}.${field} must be a boolean.`);
}
