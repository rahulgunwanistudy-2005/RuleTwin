import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { log } from '../src/logger.js';
import { NullRealtimeHub, SimulationService } from '../src/simulation.js';
import { sleep } from '../src/utils.js';

const backend = createBackend(config);
if (backend.mode === 'sub0') {
  // The Sub0-backed worker uses the adapter's durable-state methods (claimJob, saveCheckpoint,
  // insertResult, completeJob, aggregateRun). Running the loop requires a deployed Sub0 project
  // and a SUB0_SERVICE_TOKEN; fail closed rather than polling SQLite in sub0 mode.
  log('error', 'worker.sub0_runtime_pending', {
    message: 'BACKEND_MODE=sub0: deploy Sub0 and provide SUB0_SERVICE_TOKEN before running the worker.',
  });
  process.exit(1);
}
const db = backend.database;
const worker = new SimulationService(db, new NullRealtimeHub(), { embedded: false });
const runOnce = process.env.WORKER_ONCE === 'true';
let stopping = false;

process.once('SIGINT', () => {
  stopping = true;
});
process.once('SIGTERM', () => {
  stopping = true;
});

try {
  do {
    await worker.processUntilIdle();
    if (!runOnce && !stopping) await sleep(config.workerPollMs);
  } while (!runOnce && !stopping);
  log('info', 'worker.stopped', { runOnce, health: db.health() });
} catch (error) {
  log('error', 'worker.failed', { error });
  process.exitCode = 1;
} finally {
  db.close();
}
