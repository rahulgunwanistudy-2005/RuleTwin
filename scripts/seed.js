import { config } from '../src/config.js';
import { DB } from '../src/database.js';
import { seed } from '../src/demo.js';
import { log } from '../src/logger.js';

const database = new DB(config.databasePath);
try {
  const result = seed(database, { actorId: 'seed-cli', correlationId: 'seed-cli' });
  log('info', 'seed.completed', {
    databasePath: config.databasePath,
    brokenEligible: result.brokenEligible,
    fixedEligible: result.fixedEligible,
    decisionFlips: result.decisionFlips,
  });
} finally {
  database.close();
}
