import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensions = new Set(['.js', '.json', '.md', '.html', '.css', '.yml', '.yaml']);
const failures = [];

for (const file of collect(root)) {
  if (!extensions.has(path.extname(file))) continue;
  const relative = path.relative(root, file);
  const text = fs.readFileSync(file, 'utf8');
  if (!text.endsWith('\n')) failures.push(`${relative}: missing final newline`);
  text.split('\n').forEach((line, index) => {
    if (/\s+$/.test(line)) failures.push(`${relative}:${index + 1}: trailing whitespace`);
    const limits = { '.js': 220, '.css': 220, '.html': 420, '.json': 260, '.md': 620, '.yml': 220, '.yaml': 220 };
    const limit = limits[path.extname(file)] || 220;
    if (line.length > limit && !isAllowedLongLine(relative, line)) {
      failures.push(`${relative}:${index + 1}: ${line.length} characters (limit ${limit})`);
    }
  });
}

if (failures.length) {
  process.stderr.write(`${failures.slice(0, 120).join('\n')}\n`);
  if (failures.length > 120) process.stderr.write(`…and ${failures.length - 120} more.\n`);
  process.exitCode = 1;
} else {
  process.stdout.write('Formatting checks passed.\n');
}

function isAllowedLongLine(relative, line) {
  return (
    relative.endsWith('applicants.csv') ||
    relative.endsWith('webhook_events.jsonl') ||
    relative === 'package-lock.json' ||
    // Sub0 backend-definition files carry single-line SQL queries and policy descriptions that
    // cannot be wrapped inside a JSON string literal.
    relative.startsWith('sub0/abi/') ||
    relative.startsWith('sub0/policies/') ||
    /^\s*https?:\/\//.test(line)
  );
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
