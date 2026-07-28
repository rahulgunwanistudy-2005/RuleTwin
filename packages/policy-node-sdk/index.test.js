import assert from 'node:assert/strict';
import test from 'node:test';
import {
  countryRegionCoverageNode,
  defineNode,
  executeNode,
  runTestVectors,
  validateConfiguration,
} from './index.js';

test('bundled country/region coverage vectors pass', () => {
  const result = runTestVectors(countryRegionCoverageNode);
  assert.equal(result.passed, true);
  assert.equal(result.results.length, 2);
});

test('execution returns deterministic output and a human explanation', () => {
  const execution = executeNode(
    countryRegionCoverageNode,
    { countries: ['Nigeria', 'Ghana'], regions: ['Lagos'] },
    { regionCountryMap: { Lagos: 'Nigeria' } },
  );
  assert.deepEqual(execution.result, { valid: false, uncoveredCountries: ['Ghana'] });
  assert.match(execution.explanation, /Ghana/);
});

test('invalid configuration is rejected before evaluation', () => {
  const result = validateConfiguration(countryRegionCoverageNode, {});
  assert.equal(result.valid, false);
  assert.deepEqual(result.errors, ['regionCountryMap is required']);
});

test('unsafe or incomplete manifests are rejected', () => {
  assert.throws(
    () => defineNode({ type: 'x', version: '1.0', deterministic: false, inputPorts: [], outputPorts: [] }),
    /Invalid RuleTwin node/,
  );
});
