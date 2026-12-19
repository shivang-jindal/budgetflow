import assert from 'node:assert/strict';
import test from 'node:test';
import { addAccount, addCategory, importBankRows, recordSpend } from '../src/budget.ts';
import { exportCsv, exportJson } from '../src/export.ts';
import { defaultStore } from '../src/store.ts';

const NOW = new Date(2026, 11, 15, 12, 0, 0);

function populated() {
  const store = defaultStore();
  addAccount(store, 'Checking', 120000, NOW);
  addCategory(store, 'Groceries', NOW);
  importBankRows(store, [{ date: '2026-12-02', description: 'SHOP, INC.', amountMinor: -123400, line: 2 }], 0, {
    accountName: 'Checking',
    now: NOW,
  });
  recordSpend(store, store.categories[0], 5000, 'Weekly, shop', NOW);
  return store;
}

test('exportCsv writes one escaped row per transaction', () => {
  const csv = exportCsv(populated());
  assert.equal(
    csv,
    [
      'date,account,description,amount,category,note',
      '2026-12-02,Checking,"SHOP, INC.",-1234.00,,',
      '2026-12-15,,Groceries,-50.00,Groceries,"Weekly, shop"',
      '',
    ].join('\n'),
  );
});

test('exportJson carries the schema version and an export timestamp', () => {
  const store = populated();
  const parsed = JSON.parse(exportJson(store, NOW)) as {
    schemaVersion: number;
    exportedAt: string;
    transactions: unknown[];
  };
  assert.equal(parsed.schemaVersion, store.schemaVersion);
  assert.equal(parsed.exportedAt, NOW.toISOString());
  assert.equal(parsed.transactions.length, 2);
});

test('exportJson of an empty store is still valid JSON', () => {
  const parsed = JSON.parse(exportJson(defaultStore(), NOW));
  assert.deepEqual(parsed.transactions, []);
  assert.equal(parsed.currency.symbol, '$');
});
