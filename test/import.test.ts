import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { accountBalance, importBankRows } from '../src/budget.ts';
import type { ImportOptions } from '../src/budget.ts';
import { parseBankRows, parseCsv, resolveMapping } from '../src/csv.ts';
import type { Store } from '../src/store.ts';
import { defaultStore } from '../src/store.ts';

const NOW = new Date(2026, 11, 15, 12, 0, 0);
const FIXTURES = new URL('./fixtures/', import.meta.url);

function readFixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), 'utf8');
}

function importFixture(store: Store, name: string, options: Partial<ImportOptions> = {}) {
  const table = parseCsv(readFixture(name));
  const mapping = resolveMapping(table.header);
  const parsed = parseBankRows(table, mapping);
  return importBankRows(store, parsed.rows, parsed.skipped, {
    accountName: 'Checking',
    now: NOW,
    ...options,
  });
}

test('importing a simple bank CSV creates the account and all rows', () => {
  const store = defaultStore();
  const summary = importFixture(store, 'bank-simple.csv');
  assert.equal(summary.imported, 4);
  assert.equal(summary.duplicates, 0);
  assert.equal(summary.accountName, 'Checking');
  assert.equal(store.transactions.length, 4);
  assert.equal(store.accounts.length, 1);
  assert.equal(accountBalance(store, store.accounts[0].id), 121127);
});

test('importing the same CSV twice never doubles', () => {
  const store = defaultStore();
  importFixture(store, 'bank-simple.csv');
  const summary = importFixture(store, 'bank-simple.csv');
  assert.equal(summary.imported, 0);
  assert.equal(summary.duplicates, 4);
  assert.equal(store.transactions.length, 4);
});

test('debit and credit columns become signed amounts', () => {
  const store = defaultStore();
  importFixture(store, 'bank-debit-credit.csv');
  const amounts = store.transactions.map((transaction) => transaction.amountMinor);
  assert.deepEqual(amounts, [250000, -8423, -450]);
});

test('quoted descriptions and amounts survive the round trip', () => {
  const store = defaultStore();
  importFixture(store, 'bank-quoted.csv');
  const descriptions = store.transactions.map((transaction) => transaction.description);
  assert.deepEqual(descriptions, ['SHOP, INC.', 'He said "hi"']);
  assert.equal(store.transactions[0].amountMinor, -123400);
});

test('a CRLF file with a BOM imports cleanly', () => {
  const store = defaultStore();
  const summary = importFixture(store, 'bank-crlf-bom.csv');
  assert.equal(summary.imported, 2);
  assert.equal(store.transactions[1].amountMinor, 1000);
});

test('unusual headers need explicit column flags', () => {
  const table = parseCsv(readFixture('bank-weird-headers.csv'));
  assert.throws(() => resolveMapping(table.header), /--date-col/);
  const mapping = resolveMapping(table.header, {
    date: 'When',
    description: 'Who',
    amount: 'How much',
  });
  const parsed = parseBankRows(table, mapping);
  const store = defaultStore();
  const summary = importBankRows(store, parsed.rows, parsed.skipped, { accountName: 'Checking', now: NOW });
  assert.equal(summary.imported, 1);
  assert.equal(store.transactions[0].amountMinor, -1200);
});

test('dedupe is scoped per account', () => {
  const store = defaultStore();
  importFixture(store, 'bank-simple.csv', { accountName: 'Checking' });
  const summary = importFixture(store, 'bank-simple.csv', { accountName: 'Savings' });
  assert.equal(summary.imported, 4);
  assert.equal(store.transactions.length, 8);
  assert.equal(store.accounts.length, 2);
});

test('import with a category tags outflows and creates the category', () => {
  const store = defaultStore();
  importFixture(store, 'bank-simple.csv', { categoryName: 'Bills' });
  assert.equal(store.categories.length, 1);
  const categoryId = store.categories[0].id;
  const outflows = store.transactions.filter((transaction) => transaction.amountMinor < 0);
  const inflows = store.transactions.filter((transaction) => transaction.amountMinor > 0);
  assert.equal(outflows.length, 3);
  assert.ok(outflows.every((transaction) => transaction.categoryId === categoryId));
  assert.ok(inflows.every((transaction) => transaction.categoryId === null));
});
