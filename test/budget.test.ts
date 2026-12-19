import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BudgetError,
  accountBalance,
  addAccount,
  addCategory,
  ageOfMoney,
  assignAmount,
  carryoverInto,
  envelopeRows,
  importBankRows,
  monthlyReport,
  readyToAssign,
  reconcileAccount,
  recordSpend,
  renameCategory,
  requireCategory,
} from '../src/budget.ts';
import type { Store } from '../src/store.ts';
import { defaultStore } from '../src/store.ts';

const DEC_15 = new Date(2026, 11, 15, 12, 0, 0);
const NOV_10 = new Date(2026, 10, 10, 12, 0, 0);

function seeded(): Store {
  const store = defaultStore();
  addAccount(store, 'Checking', 120000, DEC_15);
  addCategory(store, 'Groceries', DEC_15);
  addCategory(store, 'Rent', DEC_15);
  return store;
}

function row(store: Store, month: string, name: string) {
  return envelopeRows(store, month).find((item) => item.category.name === name);
}

test('addAccount rejects duplicate names case-insensitively', () => {
  const store = seeded();
  assert.throws(() => addAccount(store, 'checking', 0, DEC_15), BudgetError);
});

test('addCategory rejects duplicates', () => {
  const store = seeded();
  assert.throws(() => addCategory(store, 'groceries', DEC_15), BudgetError);
});

test('assign then spend tracks the envelope', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 30000, '2026-12');
  recordSpend(store, groceries, 12000, 'shop', DEC_15);
  const groceriesRow = row(store, '2026-12', 'Groceries');
  assert.equal(groceriesRow?.assignedMinor, 30000);
  assert.equal(groceriesRow?.spentMinor, 12000);
  assert.equal(groceriesRow?.availableMinor, 18000);
});

test('assign accumulates into one assignment per month', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 10000, '2026-12');
  const assignment = assignAmount(store, groceries, 5000, '2026-12');
  assert.equal(assignment.amountMinor, 15000);
  assert.equal(store.assignments.length, 1);
});

test('unspent envelope money carries into the next month', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 10000, '2026-11');
  recordSpend(store, groceries, 4000, undefined, NOV_10);
  assignAmount(store, groceries, 20000, '2026-12');
  assert.equal(carryoverInto(store, '2026-12', groceries.id), 6000);
  assert.equal(row(store, '2026-12', 'Groceries')?.availableMinor, 26000);
});

test('overspending shows a negative available balance', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 10000, '2026-12');
  recordSpend(store, groceries, 15000, undefined, DEC_15);
  assert.equal(row(store, '2026-12', 'Groceries')?.availableMinor, -5000);
});

test('recordSpend rejects zero and negative amounts', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assert.throws(() => recordSpend(store, groceries, 0, undefined, DEC_15), BudgetError);
  assert.throws(() => recordSpend(store, groceries, -100, undefined, DEC_15), BudgetError);
});

test('readyToAssign is funds minus everything assigned', () => {
  const store = seeded();
  assert.equal(readyToAssign(store, '2026-12'), 120000);
  assignAmount(store, requireCategory(store, 'Groceries'), 30000, '2026-12');
  assert.equal(readyToAssign(store, '2026-12'), 90000);
  importBankRows(store, [{ date: '2026-12-01', description: 'Pay', amountMinor: 50000, line: 2 }], 0, {
    accountName: 'Checking',
    now: DEC_15,
  });
  assert.equal(readyToAssign(store, '2026-12'), 140000);
});

test('readyToAssign ignores money that arrives after the month', () => {
  const store = seeded();
  assert.equal(readyToAssign(store, '2026-11'), 0);
});

test('accountBalance adds imported transactions to the opening balance', () => {
  const store = seeded();
  importBankRows(store, [{ date: '2026-12-02', description: 'Shop', amountMinor: -4230, line: 2 }], 0, {
    accountName: 'Checking',
    now: DEC_15,
  });
  const account = store.accounts[0];
  assert.equal(accountBalance(store, account.id), 115770);
});

test('reconcileAccount reports the difference to a statement', () => {
  const store = seeded();
  importBankRows(store, [{ date: '2026-12-02', description: 'Shop', amountMinor: -4230, line: 2 }], 0, {
    accountName: 'Checking',
    now: DEC_15,
  });
  const result = reconcileAccount(store, 'Checking', 123456);
  assert.equal(result.expectedMinor, 115770);
  assert.equal(result.actualMinor, 123456);
  assert.equal(result.differenceMinor, 7686);
});

test('monthlyReport splits cash flow from envelope activity', () => {
  const store = seeded();
  importBankRows(
    store,
    [
      { date: '2026-12-01', description: 'Payroll', amountMinor: 250000, line: 2 },
      { date: '2026-12-02', description: 'Shop', amountMinor: -8423, line: 3 },
    ],
    0,
    { accountName: 'Checking', now: DEC_15 },
  );
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 30000, '2026-12');
  recordSpend(store, groceries, 12000, undefined, DEC_15);
  const report = monthlyReport(store, '2026-12');
  assert.equal(report.incomeMinor, 250000);
  assert.equal(report.outflowMinor, 8423);
  assert.equal(report.netMinor, 241577);
  assert.equal(report.savingsRate, 0.9663);
  assert.equal(report.envelopeSpentMinor, 12000);
  assert.equal(report.assignedMinor, 30000);
  assert.deepEqual(report.overspent, []);
});

test('monthlyReport lists overspent categories and has no savings rate without income', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  recordSpend(store, groceries, 5000, undefined, DEC_15);
  const report = monthlyReport(store, '2026-12');
  assert.equal(report.savingsRate, null);
  assert.equal(report.overspent.length, 1);
  assert.equal(report.overspent[0].name, 'Groceries');
  assert.equal(report.overspent[0].availableMinor, -5000);
});

test('age-of-money and days of buffering are deterministic with a fake clock', () => {
  const store = defaultStore();
  addAccount(store, 'Checking', 100000, new Date(2026, 9, 1, 12, 0, 0));
  importBankRows(
    store,
    [
      { date: '2026-11-01', description: 'Paycheck', amountMinor: 50000, line: 2 },
      { date: '2026-11-11', description: 'Big bill', amountMinor: -76000, line: 3 },
    ],
    0,
    { accountName: 'Checking', now: new Date(2026, 10, 11, 12, 0, 0) },
  );
  const summary = ageOfMoney(store, DEC_15);
  assert.equal(summary.ageOfMoneyDays, 41);
  assert.equal(summary.daysOfBuffering, 74);
  assert.equal(summary.cashOnHandMinor, 74000);
  assert.equal(summary.averageDailyOutflowMinor, 1000);
  assert.equal(summary.windowDays, 76);
});

test('age-of-money reports null when there is no history', () => {
  const summary = ageOfMoney(defaultStore(), DEC_15);
  assert.equal(summary.ageOfMoneyDays, null);
  assert.equal(summary.daysOfBuffering, null);
  assert.equal(summary.cashOnHandMinor, 0);
});

test('days of buffering ignores manual spend entries, which move no cash', () => {
  const store = defaultStore();
  addAccount(store, 'Checking', 100000, DEC_15);
  const fun = addCategory(store, 'Fun', DEC_15);
  recordSpend(store, fun, 5000, undefined, DEC_15);
  const summary = ageOfMoney(store, DEC_15);
  assert.equal(summary.cashOnHandMinor, 100000);
  assert.equal(summary.averageDailyOutflowMinor, 0);
  assert.equal(summary.daysOfBuffering, null);
});

test('renameCategory keeps assignments and spending attached', () => {
  const store = seeded();
  const groceries = requireCategory(store, 'Groceries');
  assignAmount(store, groceries, 10000, '2026-12');
  recordSpend(store, groceries, 2500, undefined, DEC_15);
  const renamed = renameCategory(store, 'groceries', 'Food');
  assert.equal(renamed.id, groceries.id);
  assert.equal(row(store, '2026-12', 'Food')?.availableMinor, 7500);
  assert.throws(() => renameCategory(store, 'Food', 'Rent'), /already exists/);
  assert.throws(() => renameCategory(store, 'Food', '  '), /cannot be empty/);
});
