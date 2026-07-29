import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { log } from '../src/logger.js';

// Stale-job reconciler. Runs through the backend contract so it targets Sub0 in sub0 mode
// (reconcile-stale-jobs ABI) and SQLite in local-reference mode — never both.
const backend = createBackend(config);
const serviceContext = { token: config.sub0ServiceToken };
try {
  const staleBefore = new Date(Date.now() - config.staleJobSeconds * 1_000).toISOString();
  const result = await backend.reconcileStaleJobs({
    serviceContext,
    staleBeforeIso: staleBefore,
    maxAttempts: config.workerMaxAttempts,
  });
  log('info', 'reconcile.completed', { staleBefore, mode: backend.mode, ...result });
} finally {
  backend.close();
}
