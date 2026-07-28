import { config } from '../src/config.js';
import { DB } from '../src/database.js';
import { log } from '../src/logger.js';

const database = new DB(config.databasePath);
try {
  const staleBefore = new Date(Date.now() - config.staleJobSeconds * 1_000).toISOString();
  const result = database.reconcileStaleJobs(staleBefore, config.workerMaxAttempts);
  log('info', 'reconcile.completed', { staleBefore, ...result });
} finally {
  database.close();
}
