import { config } from './config.js';
import { HttpError } from './errors.js';
import { hash, stable } from './utils.js';
import { validateApplicant, validatePolicyDocument } from './validation.js';

const PILOT_REGIONS = new Set(['Lagos', 'Abuja', 'Kano']);
const OPERATORS = new Set(['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'between_inclusive']);
const NUMERIC_OPERATORS = new Set(['lt', 'lte', 'gt', 'gte', 'between_inclusive']);
const KNOWN_FIELDS = new Map([
  ['applicant_id', 'string'],
  ['age', 'number'],
  ['country', 'string'],
  ['region', 'string'],
  ['status', 'string'],
  ['monthly_household_income_usd', 'number'],
  ['has_portfolio', 'boolean'],
  ['experience_months', 'number'],
  ['prior_program_winner', 'boolean'],
  ['identity_verified', 'boolean'],
  ['application_complete', 'boolean'],
  ['recommendation_count', 'number'],
  ['consent_to_processing', 'boolean'],
]);

export const policyHash = (policy) => hash(canonical(policy));

export function canonical(policy) {
  const copy = structuredClone(policy);
  delete copy.editor;
  delete copy.expected_static_findings;
  if (copy.metadata) {
    delete copy.metadata.editor_positions;
    if (Object.keys(copy.metadata).length === 0) delete copy.metadata;
  }
  return JSON.parse(stable(copy));
}

export function compilePolicy(inputPolicy) {
  let policy;
  try {
    policy = validatePolicyDocument(inputPolicy);
  } catch (error) {
    if (error instanceof HttpError) {
      return {
        valid: false,
        publishable: false,
        hash: null,
        findings: [finding(error.code, 'error', error.message, 'policy')],
      };
    }
    throw error;
  }

  const findings = [];
  const counters = { nodes: 0, maxDepth: 0 };
  walk(policy.logic, 'logic', findings, counters, 1, undefined, false);

  if (counters.nodes > config.maxPolicyNodes) {
    findings.push(
      finding(
        'POLICY_NODE_LIMIT_EXCEEDED',
        'error',
        `Policy contains ${counters.nodes} expressions; the limit is ${config.maxPolicyNodes}.`,
      ),
    );
  }
  if (counters.maxDepth > config.maxPolicyDepth) {
    findings.push(
      finding(
        'POLICY_DEPTH_LIMIT_EXCEEDED',
        'error',
        `Policy depth is ${counters.maxDepth}; the limit is ${config.maxPolicyDepth}.`,
      ),
    );
  }

  detectContradictions(policy.logic, 'logic', findings);
  detectGeographicScope(policy.logic, findings);

  const valid = !findings.some((item) => item.severity === 'error');
  return {
    valid,
    publishable: valid && findings.length === 0,
    hash: policyHash(policy),
    nodeCount: counters.nodes,
    depth: counters.maxDepth,
    findings: deduplicateFindings(findings),
  };
}

function walk(expression, path, findings, counters, depth, inheritedReason, branchCondition) {
  counters.nodes += 1;
  counters.maxDepth = Math.max(counters.maxDepth, depth);

  if (!expression || typeof expression !== 'object' || Array.isArray(expression)) {
    findings.push(finding('INVALID_EXPRESSION', 'error', 'Expression must be an object.', path));
    return;
  }

  if ('all' in expression || 'any' in expression) {
    const kind = 'all' in expression ? 'all' : 'any';
    const children = expression[kind];
    if (!Array.isArray(children) || children.length === 0) {
      findings.push(finding('EMPTY_GROUP', 'error', `${kind} group must contain at least one expression.`, path));
      return;
    }
    const groupReason = expression.reason || inheritedReason;
    children.forEach((child, index) =>
      walk(child, `${path}.${kind}[${index}]`, findings, counters, depth + 1, groupReason, false),
    );
    return;
  }

  if ('if' in expression) {
    if (!('then' in expression) || !('else' in expression)) {
      findings.push(finding('INCOMPLETE_BRANCH', 'error', 'Conditional branches require both then and else expressions.', path));
      return;
    }
    walk(expression.if, `${path}.if`, findings, counters, depth + 1, undefined, true);
    walk(expression.then, `${path}.then`, findings, counters, depth + 1, inheritedReason, false);
    walk(expression.else, `${path}.else`, findings, counters, depth + 1, inheritedReason, false);
    return;
  }

  if ('const' in expression) {
    if (typeof expression.const !== 'boolean') {
      findings.push(finding('INVALID_CONSTANT', 'error', 'Constant expressions must be boolean.', path));
    }
    return;
  }

  validateLeaf(expression, path, findings, inheritedReason, branchCondition);
}

function validateLeaf(expression, path, findings, inheritedReason, branchCondition) {
  if (typeof expression.field !== 'string' || expression.field.length === 0) {
    findings.push(finding('MISSING_FIELD', 'error', 'Condition is missing a field.', path));
    return;
  }
  if (!KNOWN_FIELDS.has(expression.field)) {
    findings.push(finding('UNKNOWN_FIELD', 'error', `Unknown applicant field: ${expression.field}.`, path));
  }
  if (!OPERATORS.has(expression.op)) {
    findings.push(finding('UNSUPPORTED_OPERATOR', 'error', `Unsupported operator: ${String(expression.op)}.`, path));
    return;
  }

  const expectedType = KNOWN_FIELDS.get(expression.field);
  if (expression.op === 'in') {
    if (!Array.isArray(expression.value) || expression.value.length === 0) {
      findings.push(finding('EMPTY_REFERENCE_SET', 'error', 'Membership set must contain at least one value.', path));
    } else if (expectedType && expression.value.some((value) => typeof value !== expectedType)) {
      findings.push(finding('TYPE_MISMATCH', 'error', `Membership values for ${expression.field} must be ${expectedType}.`, path));
    }
  } else if (expression.op === 'between_inclusive') {
    if (
      !Array.isArray(expression.value) ||
      expression.value.length !== 2 ||
      expression.value.some((value) => typeof value !== 'number' || !Number.isFinite(value)) ||
      expression.value[0] > expression.value[1]
    ) {
      findings.push(finding('IMPOSSIBLE_RANGE', 'error', 'Inclusive range bounds are invalid.', path));
    }
  } else if (NUMERIC_OPERATORS.has(expression.op)) {
    if (expectedType !== 'number' || typeof expression.value !== 'number' || !Number.isFinite(expression.value)) {
      findings.push(finding('TYPE_MISMATCH', 'error', `${expression.op} requires a numeric field and numeric value.`, path));
    }
  } else if (expectedType && typeof expression.value !== expectedType) {
    findings.push(finding('TYPE_MISMATCH', 'error', `Value for ${expression.field} must be ${expectedType}.`, path));
  }

  if (!branchCondition && !expression.reason && !inheritedReason) {
    findings.push(finding('MISSING_EXPLANATION', 'error', 'Every decision-affecting condition needs a reason code.', path));
  }
}

function detectContradictions(expression, path, findings) {
  if (!expression || typeof expression !== 'object') return;
  if (Array.isArray(expression.all)) {
    const simpleLeaves = expression.all.filter(isSimpleLeaf);
    const byField = new Map();
    simpleLeaves.forEach((leaf) => {
      if (!byField.has(leaf.field)) byField.set(leaf.field, []);
      byField.get(leaf.field).push(leaf);
    });
    for (const [field, leaves] of byField) {
      const contradiction = contradictionForField(leaves);
      if (contradiction) {
        findings.push(
          finding('CONTRADICTORY_PATH', 'error', `Conditions on ${field} cannot all be true.`, path, {
            field,
            conditions: leaves,
          }),
        );
      }
    }
    expression.all.forEach((child, index) => detectContradictions(child, `${path}.all[${index}]`, findings));
  }
  if (Array.isArray(expression.any)) {
    expression.any.forEach((child, index) => detectContradictions(child, `${path}.any[${index}]`, findings));
  }
  if ('if' in expression) {
    detectContradictions(expression.then, `${path}.then`, findings);
    detectContradictions(expression.else, `${path}.else`, findings);
  }
}

function contradictionForField(leaves) {
  const equals = leaves.filter((leaf) => leaf.op === 'eq').map((leaf) => leaf.value);
  if (new Set(equals.map(stable)).size > 1) return true;

  const inclusiveSets = leaves.filter((leaf) => leaf.op === 'in').map((leaf) => new Set(leaf.value));
  if (inclusiveSets.length > 1) {
    const intersection = [...inclusiveSets[0]].filter((value) => inclusiveSets.every((set) => set.has(value)));
    if (intersection.length === 0) return true;
  }

  let minimum = -Infinity;
  let maximum = Infinity;
  for (const leaf of leaves) {
    if (leaf.op === 'gt') minimum = Math.max(minimum, Number(leaf.value) + Number.EPSILON);
    if (leaf.op === 'gte') minimum = Math.max(minimum, Number(leaf.value));
    if (leaf.op === 'lt') maximum = Math.min(maximum, Number(leaf.value) - Number.EPSILON);
    if (leaf.op === 'lte') maximum = Math.min(maximum, Number(leaf.value));
    if (leaf.op === 'between_inclusive' && Array.isArray(leaf.value)) {
      minimum = Math.max(minimum, Number(leaf.value[0]));
      maximum = Math.min(maximum, Number(leaf.value[1]));
    }
  }
  return minimum > maximum;
}

function detectGeographicScope(logic, findings) {
  const countries = findValues(logic, 'country') || [];
  const globalRegion = findGlobalRegion(logic);
  if (
    countries.length > 1 &&
    globalRegion &&
    Array.isArray(globalRegion.values) &&
    globalRegion.values.every((region) => PILOT_REGIONS.has(region))
  ) {
    findings.push({
      code: 'ATTRIBUTE_COVERAGE_MISMATCH',
      severity: 'warning',
      path: globalRegion.path,
      message:
        'This region condition is satisfiable only for Nigerian pilot regions while multiple countries are in scope.',
      remediation: 'Scope the pilot-region rule under “country equals Nigeria”.',
      evidence: { countries, regions: globalRegion.values },
    });
    findings.push({
      code: 'UNSCOPED_GEOGRAPHIC_CONSTRAINT',
      severity: 'warning',
      path: globalRegion.path,
      message: 'A Nigeria-only regional condition is applied globally.',
      remediation: 'Add a country conditional before evaluating the region set.',
      evidence: { affectedCountries: countries.filter((country) => country !== 'Nigeria') },
    });
  }
}

function findValues(expression, field) {
  if (!expression || typeof expression !== 'object') return null;
  if (expression.field === field && expression.op === 'in' && Array.isArray(expression.value)) {
    return expression.value;
  }
  for (const kind of ['all', 'any']) {
    for (const child of expression[kind] || []) {
      const result = findValues(child, field);
      if (result) return result;
    }
  }
  if ('if' in expression) {
    return findValues(expression.if, field) || findValues(expression.then, field) || findValues(expression.else, field);
  }
  return null;
}

function findGlobalRegion(expression, path = 'logic') {
  if (!expression || typeof expression !== 'object') return null;
  if (expression.field === 'region' && expression.op === 'in') {
    return { values: expression.value, path };
  }
  for (const kind of ['all', 'any']) {
    for (let index = 0; index < (expression[kind] || []).length; index += 1) {
      const result = findGlobalRegion(expression[kind][index], `${path}.${kind}[${index}]`);
      if (result) return result;
    }
  }
  // A region inside an explicit branch is scoped and therefore not global.
  return null;
}

export function evaluatePolicy(inputPolicy, inputApplicant, options = {}) {
  const policy = validatePolicyDocument(inputPolicy);
  const applicant = validateApplicant(inputApplicant);
  const compilation = compilePolicy(policy);
  if (!compilation.valid) {
    throw new HttpError(422, 'INVALID_POLICY', 'Policy cannot be evaluated until compiler errors are resolved.', {
      findings: compilation.findings,
    });
  }

  const trace = [];
  const evaluation = evaluateExpression(policy.logic, applicant, trace, 'logic');
  const decision = evaluation.pass ? 'eligible' : 'ineligible';
  const reasons = [
    ...new Set(
      trace
        .filter((step) => step.pass === false && step.reason)
        .map((step) => step.reason),
    ),
  ];
  const referenceSnapshot = options.referenceSnapshot || 'demo-reference-v1';
  const result = {
    decision,
    eligible: evaluation.pass,
    reasons: reasons.length ? reasons : ['ALL_REQUIREMENTS_MET'],
    primaryReason: reasons[0] || 'ALL_REQUIREMENTS_MET',
    policyVersion: policy.version,
    policyHash: compilation.hash,
    applicantId: applicant.applicant_id,
    inputHash: hash(applicant),
    trace,
    referenceSnapshot,
    evaluatedAt: options.evaluatedAt || new Date().toISOString(),
  };
  result.traceHash = hash({
    policyHash: result.policyHash,
    inputHash: result.inputHash,
    referenceSnapshot,
    trace,
    decision,
  });
  return result;
}

function evaluateExpression(expression, applicant, trace, path) {
  if (expression.all) {
    let pass = true;
    expression.all.forEach((child, index) => {
      if (!evaluateExpression(child, applicant, trace, `${path}.all[${index}]`).pass) pass = false;
    });
    trace.push({ path, type: 'all', pass });
    return { pass };
  }

  if (expression.any) {
    let pass = false;
    expression.any.forEach((child, index) => {
      if (evaluateExpression(child, applicant, trace, `${path}.any[${index}]`).pass) pass = true;
    });
    trace.push({ path, type: 'any', pass, reason: pass ? undefined : expression.reason });
    return { pass };
  }

  if ('if' in expression) {
    const condition = evaluateLeaf(expression.if, applicant);
    const branch = condition.pass ? 'then' : 'else';
    trace.push({
      path: `${path}.if`,
      type: 'branch-condition',
      pass: true,
      matched: condition.pass,
      field: expression.if.field,
      operator: expression.if.op,
      expected: expression.if.value,
      actual: condition.actual,
      summary: `${expression.if.field} ${condition.pass ? 'matched' : 'did not match'}; selected ${branch}`,
    });
    trace.push({ path, type: 'branch', pass: true, branch });
    return evaluateExpression(expression[branch], applicant, trace, `${path}.${branch}`);
  }

  if ('const' in expression) {
    const pass = Boolean(expression.const);
    trace.push({ path, type: 'const', pass });
    return { pass };
  }

  const result = evaluateLeaf(expression, applicant);
  trace.push({
    path,
    type: 'condition',
    field: expression.field,
    operator: expression.op,
    expected: expression.value,
    actual: result.actual,
    pass: result.pass,
    reason: result.pass ? undefined : expression.reason,
  });
  return { pass: result.pass };
}

function evaluateLeaf(expression, applicant) {
  const actual = applicant[expression.field];
  switch (expression.op) {
    case 'eq':
      return { pass: actual === expression.value, actual };
    case 'neq':
      return { pass: actual !== expression.value, actual };
    case 'lt':
      return { pass: actual < expression.value, actual };
    case 'lte':
      return { pass: actual <= expression.value, actual };
    case 'gt':
      return { pass: actual > expression.value, actual };
    case 'gte':
      return { pass: actual >= expression.value, actual };
    case 'in':
      return { pass: expression.value.includes(actual), actual };
    case 'between_inclusive':
      return { pass: actual >= expression.value[0] && actual <= expression.value[1], actual };
    default:
      throw new HttpError(422, 'UNSUPPORTED_OPERATOR', `Unsupported operator: ${expression.op}.`);
  }
}

export function compare(left, right) {
  const rightByApplicant = new Map(right.map((result) => [result.applicantId, result]));
  const changed = [];

  for (const leftResult of left) {
    const rightResult = rightByApplicant.get(leftResult.applicantId);
    if (!rightResult) continue;
    if (
      leftResult.decision !== rightResult.decision ||
      stable(leftResult.reasons) !== stable(rightResult.reasons)
    ) {
      changed.push({
        applicantId: leftResult.applicantId,
        from: leftResult.decision,
        to: rightResult.decision,
        leftReasons: leftResult.reasons,
        rightReasons: rightResult.reasons,
      });
    }
  }

  return {
    changed,
    decisionFlips: changed.filter((item) => item.from !== item.to).length,
  };
}

function isSimpleLeaf(value) {
  return value && typeof value === 'object' && typeof value.field === 'string' && OPERATORS.has(value.op);
}

function finding(code, severity, message, path = 'logic', evidence = undefined) {
  return { code, severity, message, path, evidence };
}

function deduplicateFindings(findings) {
  const seen = new Set();
  return findings.filter((item) => {
    const key = `${item.code}:${item.path}:${item.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
