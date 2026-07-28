import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = collect(root).filter((file) => /\.(js|json)$/.test(file));
const failures = [];

for (const file of files) {
  const relative = path.relative(root, file);
  if (file.endsWith('.js')) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.status !== 0) failures.push(`${relative}: ${result.stderr.trim()}`);
  } else {
    try {
      JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      failures.push(`${relative}: invalid JSON (${error.message})`);
    }
  }

  const text = fs.readFileSync(file, 'utf8');
  if (relative !== 'scripts/lint.js') {
    const forbiddenSecret = new RegExp(['demo', 'webhook', 'secret'].join('-'), 'i');
    const taskMarker = new RegExp(`\\b(?:${['TO' + 'DO', 'FIX' + 'ME', 'HA' + 'CK', 'X' + 'XX'].join('|')})\\b`);
    if (forbiddenSecret.test(text)) failures.push(`${relative}: forbidden demo secret literal`);
    if (taskMarker.test(text)) failures.push(`${relative}: unresolved task marker`);
  }
  if (/console\.(?:log|debug|info)\s*\(/.test(text) && !relative.startsWith('scripts/')) {
    failures.push(`${relative}: browser/server console logging is not allowed`);
  }
  if (/debugger\s*;/.test(text)) failures.push(`${relative}: debugger statement`);
}

if (failures.length) {
  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Lint passed for ${files.length} JavaScript/JSON files.\n`);
}

function collect(directory) {
  const output = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'dist', 'build', '.next'].includes(entry.name)) continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) output.push(...collect(full));
    else output.push(full);
  }
  return output;
}
