import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  SCHEMA_VERSION,
  StoreError,
  defaultStore,
  loadStore,
  resolveHome,
  saveStore,
  storePath,
} from '../src/store.ts';

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'budgetflow-store-'));
}

test('resolveHome prefers BUDGETFLOW_HOME', () => {
  assert.equal(resolveHome({ BUDGETFLOW_HOME: path.join('tmp', 'bf') }), path.resolve('tmp', 'bf'));
});

test('resolveHome falls back to the user home directory', () => {
  assert.ok(resolveHome({}).endsWith('.budgetflow'));
});

test('loadStore returns defaults when no file exists', () => {
  const store = loadStore(tempHome());
  assert.equal(store.schemaVersion, SCHEMA_VERSION);
  assert.deepEqual(store.accounts, []);
  assert.equal(store.currency.symbol, '$');
});

test('saveStore writes atomically and round-trips', () => {
  const home = tempHome();
  const store = defaultStore();
  store.currency = { symbol: '€', code: 'EUR' };
  store.accounts.push({
    id: 'a1',
    name: 'Checking',
    openingBalanceMinor: 120000,
    openingDate: '2026-01-01',
    createdAt: '2026-01-01T00:00:00.000Z',
  });
  saveStore(home, store);
  assert.deepEqual(loadStore(home), store);
  const leftovers = fs.readdirSync(home).filter((name) => name !== 'budgetflow.json');
  assert.deepEqual(leftovers, []);
});

test('saveStore replaces an existing store', () => {
  const home = tempHome();
  const first = defaultStore();
  saveStore(home, first);
  const second = defaultStore();
  second.currency = { symbol: '£', code: 'GBP' };
  saveStore(home, second);
  assert.equal(loadStore(home).currency.code, 'GBP');
});

test('loadStore refuses to touch a corrupt store', () => {
  const home = tempHome();
  const file = storePath(home);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(file, '{ not json');
  assert.throws(() => loadStore(home), StoreError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json');
});

test('loadStore rejects a store from a newer schema version', () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(storePath(home), JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1 }));
  assert.throws(() => loadStore(home), /newer budgetflow/);
});

test('loadStore rejects a store with missing collections', () => {
  const home = tempHome();
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(storePath(home), JSON.stringify({ schemaVersion: 1, currency: { symbol: '$', code: 'USD' } }));
  assert.throws(() => loadStore(home), /corrupt/);
});
