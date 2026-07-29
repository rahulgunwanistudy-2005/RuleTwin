import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSub0Directory } from '../src/backend/sub0-contract.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const result = validateSub0Directory(path.join(root, 'sub0'));

if (result.ok) {
  process.stdout.write(
    `Sub0 contract valid: ${result.summary.models} models, ${result.summary.abis} ABIs, ` +
      `${result.summary.uniqueIndexes} unique indexes.\n`,
  );
} else {
  process.stderr.write(`Sub0 contract invalid (${result.errors.length} problems):\n`);
  for (const error of result.errors) process.stderr.write(`  - ${error}\n`);
  process.exitCode = 1;
}
