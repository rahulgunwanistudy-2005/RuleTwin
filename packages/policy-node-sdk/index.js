const SEMVER = /^\d+\.\d+\.\d+$/;
const IDENTIFIER = /^[a-z][a-z0-9.-]{2,100}$/;
const PORT_TYPES = new Set([
  'boolean',
  'number',
  'string',
  'date',
  'enum',
  'set<string>',
  'set<number>',
  'evidence',
  'decision',
  'explanation',
]);

export function defineNode(manifest) {
  const problems = [];
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new TypeError('Node manifest must be an object.');
  }
  if (!IDENTIFIER.test(manifest.type || '')) problems.push('a namespaced lowercase type');
  if (!SEMVER.test(manifest.version || '')) problems.push('a semantic version');
  if (typeof manifest.title !== 'string' || manifest.title.trim().length < 3) problems.push('a title');
  if (typeof manifest.description !== 'string' || manifest.description.trim().length < 10) problems.push('a description');
  if (manifest.deterministic !== true) problems.push('deterministic=true');
  validatePorts(manifest.inputPorts, 'inputPorts', problems);
  validatePorts(manifest.outputPorts, 'outputPorts', problems);
  if (!isPlainObject(manifest.configurationSchema)) problems.push('a configurationSchema object');
  if (!Array.isArray(manifest.testVectors) || manifest.testVectors.length < 2) problems.push('at least two test vectors');
  if (typeof manifest.evaluate !== 'function') problems.push('an evaluate function');
  if (typeof manifest.explain !== 'function') problems.push('an explain function');
  if (problems.length) throw new TypeError(`Invalid RuleTwin node: ${problems.join(', ')}.`);
  return Object.freeze({ ...manifest, inputPorts: freezePorts(manifest.inputPorts), outputPorts: freezePorts(manifest.outputPorts) });
}

export function validateConfiguration(manifest, configuration) {
  const node = defineNode(manifest);
  const schema = node.configurationSchema;
  if (!isPlainObject(configuration)) return { valid: false, errors: ['configuration must be an object'] };
  const errors = [];
  for (const field of schema.required || []) {
    if (!(field in configuration)) errors.push(`${field} is required`);
  }
  for (const [field, definition] of Object.entries(schema.properties || {})) {
    if (!(field in configuration)) continue;
    const value = configuration[field];
    if (definition.type && typeof value !== definition.type) errors.push(`${field} must be ${definition.type}`);
    if (definition.enum && !definition.enum.includes(value)) errors.push(`${field} must be one of ${definition.enum.join(', ')}`);
  }
  return { valid: errors.length === 0, errors };
}

export function executeNode(manifest, inputs, configuration, context = {}) {
  const node = defineNode(manifest);
  const configurationResult = validateConfiguration(node, configuration);
  if (!configurationResult.valid) throw new TypeError(configurationResult.errors.join('; '));
  const first = node.evaluate(structuredClone(inputs), structuredClone(configuration), structuredClone(context));
  const second = node.evaluate(structuredClone(inputs), structuredClone(configuration), structuredClone(context));
  if (JSON.stringify(first) !== JSON.stringify(second)) {
    throw new Error(`Node ${node.type}@${node.version} is not deterministic.`);
  }
  const explanation = node.explain(structuredClone(first), structuredClone(configuration), structuredClone(context));
  if (typeof explanation !== 'string' || explanation.trim().length === 0) {
    throw new TypeError('Node explanation must be a non-empty string.');
  }
  return { result: first, explanation };
}

export function runTestVectors(manifest) {
  const node = defineNode(manifest);
  const results = node.testVectors.map((vector) => {
    try {
      const execution = executeNode(node, vector.inputs, vector.configuration || {}, vector.context || {});
      return {
        name: vector.name,
        deterministic: true,
        matches: JSON.stringify(execution.result) === JSON.stringify(vector.expected),
        explanation: execution.explanation,
      };
    } catch (error) {
      return { name: vector.name, deterministic: false, matches: false, error: error.message };
    }
  });
  return { passed: results.every((result) => result.deterministic && result.matches), results };
}

export const countryRegionCoverageNode = defineNode({
  type: 'ruletwin.country-region-coverage',
  version: '1.0.0',
  title: 'Country/region coverage',
  description: 'Detects target countries that cannot satisfy a configured region set.',
  deterministic: true,
  inputPorts: [
    { name: 'countries', type: 'set<string>', required: true },
    { name: 'regions', type: 'set<string>', required: true },
  ],
  outputPorts: [
    { name: 'valid', type: 'boolean', required: true },
    { name: 'uncoveredCountries', type: 'set<string>', required: true },
  ],
  configurationSchema: {
    type: 'object',
    required: ['regionCountryMap'],
    properties: { regionCountryMap: { type: 'object' } },
  },
  evaluate(inputs, configuration) {
    const coveredCountries = new Set(inputs.regions.map((region) => configuration.regionCountryMap[region]).filter(Boolean));
    const uncoveredCountries = inputs.countries.filter((country) => !coveredCountries.has(country));
    return { valid: uncoveredCountries.length === 0, uncoveredCountries };
  },
  explain(result) {
    return result.valid
      ? 'Every target country is represented by the configured region set.'
      : `No configured region can satisfy: ${result.uncoveredCountries.join(', ')}.`;
  },
  testVectors: [
    {
      name: 'global Nigeria regions leave Ghana uncovered',
      inputs: { countries: ['Nigeria', 'Ghana'], regions: ['Lagos'] },
      configuration: { regionCountryMap: { Lagos: 'Nigeria' } },
      expected: { valid: false, uncoveredCountries: ['Ghana'] },
    },
    {
      name: 'Nigeria-only scope is covered',
      inputs: { countries: ['Nigeria'], regions: ['Lagos', 'Abuja'] },
      configuration: { regionCountryMap: { Lagos: 'Nigeria', Abuja: 'Nigeria' } },
      expected: { valid: true, uncoveredCountries: [] },
    },
  ],
});

function validatePorts(ports, label, problems) {
  if (!Array.isArray(ports)) {
    problems.push(`${label} array`);
    return;
  }
  const names = new Set();
  for (const port of ports) {
    if (!isPlainObject(port) || !/^[a-z][A-Za-z0-9]*$/.test(port.name || '')) {
      problems.push(`valid ${label} names`);
      continue;
    }
    if (names.has(port.name)) problems.push(`unique ${label} names`);
    names.add(port.name);
    if (!PORT_TYPES.has(port.type)) problems.push(`supported ${label} types`);
    if (typeof port.required !== 'boolean') problems.push(`${label}.required booleans`);
  }
}

function freezePorts(ports) {
  return Object.freeze(ports.map((port) => Object.freeze({ ...port })));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
