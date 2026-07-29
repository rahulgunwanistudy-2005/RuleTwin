import { DB } from '../database.js';
import { HttpError } from '../errors.js';
import { assertImplementsContract, BACKEND_CONTRACT_METHODS } from './contract.js';
import { LocalReferenceAdapter } from './local-reference-adapter.js';
import { Sub0Adapter } from './sub0-adapter.js';
import { Sub0Client } from './sub0-client.js';

export const BACKEND_MODES = Object.freeze(['local-reference', 'sub0']);

// Build the active backend from configuration.
//
// Guarantees:
//   - BACKEND_MODE=sub0 with missing config FAILS CLOSED (throws) — no silent SQLite fallback.
//   - BACKEND_MODE=sub0 NEVER constructs the SQLite DB (authoritative records never touch SQLite).
//   - local-reference is the default and is never labelled as Sub0.
//
// The returned object delegates every domain contract method to the active adapter, so the rest
// of the application calls `backend.<method>()` without knowing which adapter is behind it.
//
// `deps` allows tests to inject a DB constructor spy and a fetch implementation (e.g. the in-memory
// Sub0 emulator used by the sub0 data-plane tests).
export function createBackend(cfg, deps = {}) {
  const mode = cfg.backendMode || 'local-reference';

  if (mode === 'sub0') {
    if (!cfg.sub0BaseUrl) {
      throw new HttpError(
        503,
        'SUB0_CONFIG_MISSING',
        'BACKEND_MODE=sub0 requires SUB0_BASE_URL. Refusing to start (no SQLite fallback).',
      );
    }
    const client = new Sub0Client({
      baseUrl: cfg.sub0BaseUrl,
      serviceToken: cfg.sub0ServiceToken,
      timeoutMs: cfg.sub0TimeoutMs,
      fetchImpl: deps.fetchImpl,
    });
    const adapter = assertImplementsContract(new Sub0Adapter(client, { serviceToken: cfg.sub0ServiceToken }), 'sub0');
    return descriptor(adapter, { sqliteOpened: false, client });
  }

  if (mode === 'local-reference') {
    const DbCtor = deps.Db || DB;
    const db = new DbCtor(cfg.databasePath);
    const adapter = assertImplementsContract(new LocalReferenceAdapter(db), 'local-reference');
    return descriptor(adapter, { sqliteOpened: true, db });
  }

  throw new HttpError(500, 'BACKEND_MODE_INVALID', `Unknown BACKEND_MODE: ${mode}`);
}

function descriptor(adapter, meta) {
  const backend = {
    mode: adapter.mode,
    adapter,
    // In local-reference mode this is the raw SQLite DB (exposed only for the local api tests).
    // In sub0 mode this is null: no authoritative record is read from or written to SQLite.
    database: adapter.database,
    client: meta.client || null,
    sqliteOpened: meta.sqliteOpened,
    close() {
      if (meta.db && typeof meta.db.close === 'function') meta.db.close();
    },
  };
  // Delegate every domain contract method to the active adapter.
  for (const name of BACKEND_CONTRACT_METHODS) {
    backend[name] = (...args) => adapter[name](...args);
  }
  return backend;
}
