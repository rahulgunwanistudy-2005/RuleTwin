import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';

// Live reachability probe for a deployed Sub0 backend. Forces sub0 mode regardless of BACKEND_MODE.
try {
  const backend = createBackend({ ...config, backendMode: 'sub0' });
  const health = await backend.health();
  process.stdout.write(`${JSON.stringify({ backend: 'sub0', ...health }, null, 2)}\n`);
  if (!health.reachable) process.exitCode = 1;
} catch (error) {
  process.stderr.write(`Sub0 health check failed: ${error.code || 'ERROR'} — ${error.message}\n`);
  process.exitCode = 1;
}
