import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const isTest = process.env.NODE_ENV === 'test';
const isProduction = process.env.NODE_ENV === 'production';

function booleanEnv(name, fallback) {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${name} must be "true" or "false".`);
}

function integerEnv(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function secretEnv(name, { minimum = 24, allowGenerated = false } = {}) {
  const value = process.env[name];
  if (value && value.length >= minimum && !value.startsWith('replace-with-')) return value;
  if (allowGenerated) return crypto.randomBytes(32).toString('hex');
  throw new Error(`${name} must be configured with at least ${minimum} non-placeholder characters.`);
}

const allowGeneratedSecrets = isTest || (!isProduction && booleanEnv('PUBLIC_DEMO_MODE', true));

export const config = Object.freeze({
  root: projectRoot,
  port: integerEnv('PORT', 8787, { min: 1, max: 65_535 }),
  databasePath: path.resolve(process.env.DATABASE_PATH || path.join(projectRoot, 'data/ruletwin.db')),
  publicDemoMode: booleanEnv('PUBLIC_DEMO_MODE', !isProduction),
  embeddedWorker: booleanEnv('SIMULATION_EMBEDDED_WORKER', true),
  faultInjection: booleanEnv('DEMO_FAULT_INJECTION', !isProduction),
  simulationDelayMs: integerEnv('SIMULATION_DELAY_MS', isTest ? 0 : 35, { min: 0, max: 5_000 }),
  sessionSecret: secretEnv('SESSION_SECRET', { minimum: 32, allowGenerated: allowGeneratedSecrets }),
  webhookSecret: secretEnv('WEBHOOK_SECRET', { minimum: 32, allowGenerated: allowGeneratedSecrets }),
  publishedApiKey: secretEnv('PUBLISHED_API_KEY', { minimum: 24, allowGenerated: allowGeneratedSecrets }),
  trustProxy: booleanEnv('TRUST_PROXY', false),
  backendMode: process.env.BACKEND_MODE || 'local-reference',
  sub0BaseUrl: process.env.SUB0_BASE_URL || '',
  sub0ServiceToken: process.env.SUB0_SERVICE_TOKEN || '',
  sub0TimeoutMs: integerEnv('SUB0_TIMEOUT_MS', 8000, { min: 500, max: 60_000 }),
  sub0PublishedSlug: process.env.SUB0_PUBLISHED_SLUG || 'west-africa-creator-launch-v2',
  sub0DatasetStorageUrl: process.env.SUB0_DATASET_STORAGE_URL || '',
  maxJsonBytes: 256 * 1024,
  maxCsvBytes: 512 * 1024,
  maxPolicyNodes: 250,
  maxPolicyDepth: 40,
  sessionTtlSeconds: 60 * 60,
  realtimeTtlSeconds: 10 * 60,
  staleJobSeconds: 60,
  workerMaxAttempts: 3,
  workerPollMs: integerEnv('WORKER_POLL_MS', 500, { min: 50, max: 60_000 }),
});
