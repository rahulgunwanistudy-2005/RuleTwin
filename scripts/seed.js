import { createBackend } from '../src/backend/index.js';
import { config } from '../src/config.js';
import { seedWorkspace } from '../src/demo.js';
import { log } from '../src/logger.js';

// Seed the demo workspace through the backend contract. In local-reference mode this writes to
// SQLite; in sub0 mode it seeds the deployed Sub0 project (see also npm run sub0:bootstrap).
const backend = createBackend(config);
try {
  const result = await seedWorkspace(backend, { actorId: 'seed-cli', correlationId: 'seed-cli' });
  log('info', 'seed.completed', {
    mode: backend.mode,
    brokenEligible: result.brokenEligible,
    fixedEligible: result.fixedEligible,
    decisionFlips: result.decisionFlips,
  });
} finally {
  backend.close();
}
