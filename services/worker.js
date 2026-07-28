import { config } from '../src/config.js';
import { DB } from '../src/database.js';
import { log } from '../src/logger.js';
import { NullRealtimeHub, SimulationService } from '../src/simulation.js';
import { sleep } from '../src/utils.js';

const db = new DB(config.databasePath);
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
