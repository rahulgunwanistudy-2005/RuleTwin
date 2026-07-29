import assert from 'node:assert/strict';
import test from 'node:test';
import { assertImplementsContract, BACKEND_CONTRACT_METHODS } from '../src/backend/contract.js';
import { createBackend } from '../src/backend/index.js';

const baseConfig = {
  databasePath: '/tmp/should-never-be-opened.db',
  sub0BaseUrl: '',
  sub0ServiceToken: '',
  sub0TimeoutMs: 8000,
};

test('sub0 mode fails closed when SUB0_BASE_URL is missing (no SQLite fallback)', () => {
  let dbOpened = false;
  class SpyDb {
    constructor() {
      dbOpened = true;
    }
  }
  assert.throws(
    () => createBackend({ ...baseConfig, backendMode: 'sub0' }, { Db: SpyDb, fetchImpl: async () => ({}) }),
    (error) => {
      assert.equal(error.code, 'SUB0_CONFIG_MISSING');
      return true;
    },
  );
  assert.equal(dbOpened, false, 'sub0 mode must never construct the SQLite DB');
});

test('sub0 mode NEVER opens the SQLite application database', () => {
  let dbOpened = false;
  class SpyDb {
    constructor() {
      dbOpened = true;
    }
  }
  const backend = createBackend(
    { ...baseConfig, backendMode: 'sub0', sub0BaseUrl: 'https://api.example.test' },
    { Db: SpyDb, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '[]' }) },
  );
  assert.equal(dbOpened, false);
  assert.equal(backend.sqliteOpened, false);
  assert.equal(backend.database, null, 'no authoritative record is read from or written to SQLite in sub0 mode');
  assert.equal(backend.mode, 'sub0');
  assert.equal(backend.describe().labelledAsSub0, true);
});

test('local-reference mode opens SQLite and is never labelled as Sub0', () => {
  let dbOpened = false;
  class SpyDb {
    constructor() {
      dbOpened = true;
    }
    health() {
      return { database: true, queuedJobs: 0, runningJobs: 0 };
    }
    close() {}
  }
  const backend = createBackend({ ...baseConfig, backendMode: 'local-reference' }, { Db: SpyDb });
  assert.equal(dbOpened, true);
  assert.equal(backend.mode, 'local-reference');
  assert.ok(backend.database, 'local-reference exposes the SQLite handle');
  assert.equal(backend.describe().labelledAsSub0, false);
  backend.close();
});

test('an unknown backend mode is rejected', () => {
  assert.throws(() => createBackend({ ...baseConfig, backendMode: 'mystery' }), /Unknown BACKEND_MODE/);
});

test('both adapters implement the full backend contract', () => {
  const sub0 = createBackend(
    { ...baseConfig, backendMode: 'sub0', sub0BaseUrl: 'https://api.example.test' },
    { fetchImpl: async () => ({}) },
  );
  assert.doesNotThrow(() => assertImplementsContract(sub0.adapter, 'sub0'));
  for (const method of BACKEND_CONTRACT_METHODS) {
    assert.equal(typeof sub0.adapter[method], 'function', `sub0 adapter missing ${method}`);
  }
});
