import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { log } from '../src/logger.js';
import { NullRealtimeHub, SimulationService } from '../src/simulation.js';
import { sleep } from '../src/utils.js';

// The standalone worker drives the simulation lifecycle entirely through the backend contract.
// In sub0 mode it claims/checkpoints/inserts/completes/aggregates through Sub0 ABIs (never
// SQLite); it fails closed without a service token rather than degrading to a local store.
const backend = createBackend(config);
if (backend.mode === 'sub0' && !config.sub0ServiceToken) {
  log('error', 'worker.sub0_service_token_missing', {
    message: 'BACKEND_MODE=sub0: set SUB0_SERVICE_TOKEN before running the worker. Refusing to start.',
  });
  process.exit(1);
}

const serviceContext = { token: config.sub0ServiceToken };
const worker = new SimulationService(backend, new NullRealtimeHub(), { embedded: false, serviceContext });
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
  log('info', 'worker.stopped', { runOnce, mode: backend.mode, health: await backend.health() });
} catch (error) {
  log('error', 'worker.failed', { error });
  process.exitCode = 1;
} finally {
  backend.close();
}
