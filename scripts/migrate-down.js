import { config } from '../src/config.js';
import { DB } from '../src/database.js';

if (process.env.ALLOW_DESTRUCTIVE_MIGRATION !== 'true') {
  throw new Error('Set ALLOW_DESTRUCTIVE_MIGRATION=true to drop the local RuleTwin schema.');
}
const database = new DB(config.databasePath);
try {
  database.rollbackAll();
  process.stdout.write(`Rolled back the local SQLite schema at ${config.databasePath}.\n`);
} finally {
  database.close();
}
