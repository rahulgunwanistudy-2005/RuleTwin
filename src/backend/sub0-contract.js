import fs from 'node:fs';
import path from 'node:path';

// Offline validator for the sub0/ backend definition. It checks the authored Sub0 files against
// the documented Sub0 syntax rules — no network, no credentials. Used by scripts/sub0-validate.js
// and tests/sub0-contract.test.js.

const FIELD_TYPES = new Set(['String', 'Number', 'Float', 'Boolean', 'DateTime', 'JSON_OBJECT', 'JSON_ARRAY']);
const BUILTIN_MODELS = new Set(['_user']);

export const REQUIRED_MODELS = Object.freeze([
  'organizations',
  'memberships',
  'programs',
  'policy_versions',
  'datasets',
  'simulation_runs',
  'simulation_jobs',
  'simulation_results',
  'decision_traces',
  'published_endpoints',
  'api_keys',
  'webhook_events',
  'audit_events',
]);

export const REQUIRED_ABIS = Object.freeze([
  'auth-issue-session',
  'workspace-bootstrap',
  'organization-ensure',
  'program-ensure',
  'policy-version-ensure',
  'policy-version-get',
  'policy-version-list',
  'policy-save-draft',
  'policy-publish',
  'dataset-register',
  'dataset-get',
  'dataset-list',
  'dataset-snapshot',
  'simulation-create',
  'simulation-get',
  'simulation-results',
  'trace-get',
  'worker-claim-job',
  'worker-save-checkpoint',
  'worker-insert-result',
  'worker-complete-job',
  'worker-aggregate-run',
  'evaluate-published',
  'webhook-ingest',
  'audit-append',
  'audit-list',
  'reconcile-stale-jobs',
]);

export const REQUIRED_UNIQUE_INDEXES = Object.freeze([
  'ux_memberships_org_user',
  'ux_programs_org_slug',
  'ux_policy_versions_program_version',
  'ux_datasets_org_checksum',
  'ux_simulation_runs_org_idem',
  'ux_simulation_jobs_run_shard',
  'ux_simulation_results_run_applicant',
  'ux_published_endpoints_org_slug',
  'ux_api_keys_key_hash',
  'ux_webhook_events_identity',
]);

const REQUIRED_ROLES = ['owner', 'reviewer', 'auditor', 'api_consumer', 'service_worker'];
const ACCESSOR_RE = /^\$(ENV|PAYLOAD|HEADER|PROTECTED|DATETIME|GENERATOR)(\.[A-Za-z0-9_.-]+)?$/;
const PLACEHOLDER_RE = /\b(REPLACE[-_]WITH|CHANGE[-_]?ME|YOUR[-_](?:TOKEN|SECRET|KEY)|PLACEHOLDER)\b/i;

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function listJson(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.join(dir, name));
}

function validateModel(name, model, knownModels, errors) {
  const fields = Object.entries(model);
  if (fields.length === 0) errors.push(`model ${name}: no fields`);
  let primaryKeys = 0;
  for (const [fieldName, def] of fields) {
    if (!def || typeof def !== 'object') {
      errors.push(`model ${name}.${fieldName}: not an object`);
      continue;
    }
    if (!FIELD_TYPES.has(def.type)) errors.push(`model ${name}.${fieldName}: invalid type ${def.type}`);
    if (def.primary_key === true) primaryKeys += 1;
    if (def.type === 'JSON_OBJECT' && typeof def.properties !== 'object') {
      errors.push(`model ${name}.${fieldName}: JSON_OBJECT requires properties`);
    }
    if (def.type === 'JSON_ARRAY' && typeof def.property_type !== 'string') {
      errors.push(`model ${name}.${fieldName}: JSON_ARRAY requires property_type`);
    }
    if (def.foreign_key) {
      const target = def.foreign_key.of;
      if (!knownModels.has(target) && !BUILTIN_MODELS.has(target)) {
        errors.push(`model ${name}.${fieldName}: foreign_key references unknown model ${target}`);
      }
      if (typeof def.foreign_key.key !== 'string') {
        errors.push(`model ${name}.${fieldName}: foreign_key requires key`);
      }
    }
  }
  if (primaryKeys !== 1) errors.push(`model ${name}: expected exactly one primary_key, found ${primaryKeys}`);
}

function validateAbi(name, abi, errors) {
  if (typeof abi.id !== 'string') errors.push(`abi ${name}: missing id`);
  if (typeof abi.resource !== 'string') errors.push(`abi ${name}: missing resource`);
  if (!Array.isArray(abi.actionables) || abi.actionables.length === 0) {
    errors.push(`abi ${name}: missing actionables`);
    return;
  }
  for (const action of abi.actionables) {
    if (action.id === undefined) errors.push(`abi ${name}: actionable missing id`);
    if (typeof action.mode !== 'string') errors.push(`abi ${name}: actionable missing mode`);
    if (action.mode === 'QUERY') {
      if (!action.sql_query || typeof action.sql_query.query !== 'string') {
        errors.push(`abi ${name}: QUERY actionable missing sql_query.query`);
        continue;
      }
      const params = action.sql_query.parameters || [];
      if (!Array.isArray(params)) {
        errors.push(`abi ${name}: sql_query.parameters must be an array`);
        continue;
      }
      const known = collectDependsNames(action);
      for (const param of params) {
        if (typeof param !== 'string') continue;
        if (param.startsWith('$')) {
          if (!ACCESSOR_RE.test(param)) errors.push(`abi ${name}: invalid accessor ${param}`);
        } else if (!known.has(param)) {
          errors.push(`abi ${name}: parameter "${param}" is neither an accessor nor a depends_on value`);
        }
      }
    }
  }
}

function collectDependsNames(action) {
  const names = new Set();
  for (const dep of action.depends_on || []) {
    for (const extract of dep.extract_response_for || []) {
      if (extract.for) names.add(extract.for);
    }
  }
  return names;
}

// Validate the whole sub0/ directory. Returns { ok, errors, summary }.
export function validateSub0Directory(rootDir) {
  const errors = [];
  const modelsDir = path.join(rootDir, 'models');
  const abiDir = path.join(rootDir, 'abi');

  const modelFiles = listJson(modelsDir);
  const knownModels = new Set(modelFiles.map((file) => path.basename(file, '.json')));
  for (const required of REQUIRED_MODELS) {
    if (!knownModels.has(required)) errors.push(`missing required model: ${required}`);
  }
  for (const file of modelFiles) {
    let model;
    try {
      model = readJson(file);
    } catch (error) {
      errors.push(`model ${path.basename(file)}: invalid JSON (${error.message})`);
      continue;
    }
    validateModel(path.basename(file, '.json'), model, knownModels, errors);
  }

  const abiFiles = listJson(abiDir);
  const knownAbis = new Set();
  for (const file of abiFiles) {
    let abi;
    try {
      abi = readJson(file);
    } catch (error) {
      errors.push(`abi ${path.basename(file)}: invalid JSON (${error.message})`);
      continue;
    }
    if (abi.resource) knownAbis.add(abi.resource);
    validateAbi(path.basename(file, '.json'), abi, errors);
  }
  for (const required of REQUIRED_ABIS) {
    if (!knownAbis.has(required)) errors.push(`missing required ABI resource: ${required}`);
  }

  const accessFile = path.join(rootDir, 'policies', 'access-control.json');
  if (!fs.existsSync(accessFile)) {
    errors.push('missing policies/access-control.json');
  } else {
    const access = readJson(accessFile);
    for (const role of REQUIRED_ROLES) {
      if (!access.roles || !access.roles[role]) errors.push(`access-control: missing role ${role}`);
    }
    if (!Array.isArray(access.enforced_invariants) || access.enforced_invariants.length === 0) {
      errors.push('access-control: missing enforced_invariants');
    }
  }

  const migrationFile = path.join(rootDir, 'migrations', '001_unique_indexes.sql');
  if (!fs.existsSync(migrationFile)) {
    errors.push('missing migrations/001_unique_indexes.sql');
  } else {
    const sql = fs.readFileSync(migrationFile, 'utf8');
    for (const index of REQUIRED_UNIQUE_INDEXES) {
      if (!sql.includes(index)) errors.push(`unique-index migration missing: ${index}`);
    }
  }

  for (const file of [...modelFiles, ...abiFiles]) {
    const text = fs.readFileSync(file, 'utf8');
    if (PLACEHOLDER_RE.test(text)) errors.push(`${path.relative(rootDir, file)}: contains a placeholder value`);
  }

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      models: knownModels.size,
      abis: knownAbis.size,
      requiredModels: REQUIRED_MODELS.length,
      requiredAbis: REQUIRED_ABIS.length,
      uniqueIndexes: REQUIRED_UNIQUE_INDEXES.length,
    },
  };
}
