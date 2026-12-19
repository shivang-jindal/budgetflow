/**
 * Budget domain logic: accounts, envelopes, assignments, spending, imports,
 * reports, reconciliation and age of money. Every function is pure over the
 * store object it is given, and takes its clock as an argument.
 */

import { randomUUID } from 'node:crypto';
import type { BankRow } from './csv.ts';
import { dedupeKey } from './csv.ts';
import { addDays, daysBetween, monthOf, todayIso } from './dates.ts';
import type { Account, Assignment, Category, LedgerTransaction, Store } from './store.ts';

export class BudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BudgetError';
  }
}

function assertMonth(month: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new BudgetError(`Invalid month "${month}". Use YYYY-MM, e.g. 2026-12.`);
  }
}

export function findAccount(store: Store, name: string): Account | undefined {
  const needle = name.trim().toLowerCase();
  return store.accounts.find((account) => account.name.toLowerCase() === needle);
}

export function requireAccount(store: Store, name: string): Account {
  const account = findAccount(store, name);
  if (!account) {
    throw new BudgetError(`Account "${name}" not found. Add it with: budgetflow accounts add "${name}" --balance 0`);
  }
  return account;
}

export function findCategory(store: Store, name: string): Category | undefined {
  const needle = name.trim().toLowerCase();
  return store.categories.find((category) => category.name.toLowerCase() === needle);
}

export function requireCategory(store: Store, name: string): Category {
  const category = findCategory(store, name);
  if (!category) {
    throw new BudgetError(`Category "${name}" not found. Add it with: budgetflow categories add "${name}"`);
  }
  return category;
}

export function addAccount(store: Store, name: string, openingBalanceMinor: number, now: Date): Account {
  const clean = name.trim();
  if (clean === '') throw new BudgetError('Account name cannot be empty.');
  if (findAccount(store, clean)) {
    throw new BudgetError(`Account "${clean}" already exists. Reconcile it instead: budgetflow reconcile "${clean}" --balance <amount>`);
  }
  if (!Number.isInteger(openingBalanceMinor)) {
    throw new BudgetError('Opening balance must be a whole number of minor units.');
  }
  const account: Account = {
    id: randomUUID(),
    name: clean,
    openingBalanceMinor,
    openingDate: todayIso(now),
    createdAt: now.toISOString(),
  };
  store.accounts.push(account);
  return account;
}

export function addCategory(store: Store, name: string, now: Date): Category {
  const clean = name.trim();
  if (clean === '') throw new BudgetError('Category name cannot be empty.');
  if (findCategory(store, clean)) {
    throw new BudgetError(`Category "${clean}" already exists.`);
  }
  const category: Category = { id: randomUUID(), name: clean, createdAt: now.toISOString() };
  store.categories.push(category);
  return category;
}

/**
 * Rename an envelope. Assignments and transactions reference the category by
 * id, so history stays attached under the new name.
 */
export function renameCategory(store: Store, name: string, newName: string): Category {
  const category = requireCategory(store, name);
  const clean = newName.trim();
  if (clean === '') throw new BudgetError('Category name cannot be empty.');
  const clash = findCategory(store, clean);
  if (clash && clash.id !== category.id) {
    throw new BudgetError(`Category "${clash.name}" already exists.`);
  }
  category.name = clean;
  return category;
}

export function assignAmount(store: Store, category: Category, amountMinor: number, month: string): Assignment {
  assertMonth(month);
  if (!Number.isInteger(amountMinor)) throw new BudgetError('Assigned amount must be a whole number of minor units.');
  const existing = store.assignments.find((item) => item.month === month && item.categoryId === category.id);
  if (existing) {
    existing.amountMinor += amountMinor;
    return existing;
  }
  const assignment: Assignment = { month, categoryId: category.id, amountMinor };
  store.assignments.push(assignment);
  return assignment;
}

export function recordSpend(
  store: Store,
  category: Category,
  amountMinor: number,
  note: string | undefined,
  now: Date,
): LedgerTransaction {
  if (amountMinor <= 0) {
    throw new BudgetError('Spend amount must be positive; it is recorded as an outflow.');
  }
  const transaction: LedgerTransaction = {
    id: randomUUID(),
    date: todayIso(now),
    accountId: null,
    categoryId: category.id,
    description: category.name,
    amountMinor: -amountMinor,
    note: note ?? null,
    source: 'spend',
    dedupeKey: null,
    createdAt: now.toISOString(),
  };
  store.transactions.push(transaction);
  return transaction;
}

export function assignedForMonth(store: Store, month: string, categoryId: string): number {
  let total = 0;
  for (const assignment of store.assignments) {
    if (assignment.month === month && assignment.categoryId === categoryId) total += assignment.amountMinor;
  }
  return total;
}

export function spentForMonth(store: Store, month: string, categoryId: string): number {
  let spent = 0;
  for (const transaction of store.transactions) {
    if (transaction.categoryId === categoryId && monthOf(transaction.date) === month) {
      spent -= transaction.amountMinor;
    }
  }
  return spent;
}

/** Balance left in an envelope at the end of the previous month. */
export function carryoverInto(store: Store, month: string, categoryId: string): number {
  let balance = 0;
  for (const assignment of store.assignments) {
    if (assignment.categoryId === categoryId && assignment.month < month) balance += assignment.amountMinor;
  }
  for (const transaction of store.transactions) {
    if (transaction.categoryId === categoryId && monthOf(transaction.date) < month) {
      balance += transaction.amountMinor; // outflows are negative, so this reduces the balance
    }
  }
  return balance;
}

export interface EnvelopeRow {
  category: Category;
  carryoverMinor: number;
  assignedMinor: number;
  spentMinor: number;
  availableMinor: number;
}

export function envelopeRows(store: Store, month: string): EnvelopeRow[] {
  assertMonth(month);
  return store.categories.map((category) => {
    const carryoverMinor = carryoverInto(store, month, category.id);
    const assignedMinor = assignedForMonth(store, month, category.id);
    const spentMinor = spentForMonth(store, month, category.id);
    return {
      category,
      carryoverMinor,
      assignedMinor,
      spentMinor,
      availableMinor: carryoverMinor + assignedMinor - spentMinor,
    };
  });
}

/** Income that has not been assigned to an envelope yet (can be negative). */
export function readyToAssign(store: Store, month: string): number {
  assertMonth(month);
  let funds = 0;
  for (const account of store.accounts) {
    if (monthOf(account.openingDate) <= month) funds += account.openingBalanceMinor;
  }
  for (const transaction of store.transactions) {
    if (transaction.amountMinor > 0 && monthOf(transaction.date) <= month) {
      funds += transaction.amountMinor;
    }
  }
  let assigned = 0;
  for (const assignment of store.assignments) {
    if (assignment.month <= month) assigned += assignment.amountMinor;
  }
  return funds - assigned;
}

export function accountBalance(store: Store, accountId: string): number {
  const account = store.accounts.find((item) => item.id === accountId);
  if (!account) throw new BudgetError(`Account id "${accountId}" does not exist.`);
  let balance = account.openingBalanceMinor;
  for (const transaction of store.transactions) {
    if (transaction.accountId === accountId) balance += transaction.amountMinor;
  }
  return balance;
}

export interface Reconciliation {
  account: Account;
  expectedMinor: number;
  actualMinor: number;
  differenceMinor: number;
}

export function reconcileAccount(store: Store, accountName: string, actualMinor: number): Reconciliation {
  const account = requireAccount(store, accountName);
  const expectedMinor = accountBalance(store, account.id);
  return {
    account,
    expectedMinor,
    actualMinor,
    differenceMinor: actualMinor - expectedMinor,
  };
}

export interface ImportOptions {
  accountName: string;
  categoryName?: string | undefined;
  now: Date;
}

export interface ImportSummary {
  imported: number;
  duplicates: number;
  skipped: number;
  accountName: string;
}

/**
 * Add bank rows to the ledger. A row is a duplicate when the same account
 * already holds the same (date, amount, normalized description) key, so
 * importing one statement twice never doubles it.
 */
export function importBankRows(
  store: Store,
  rows: BankRow[],
  skipped: number,
  options: ImportOptions,
): ImportSummary {
  const name = options.accountName.trim();
  if (name === '') throw new BudgetError('Account name cannot be empty.');
  const account = findAccount(store, name) ?? addAccount(store, name, 0, options.now);
  let categoryId: string | null = null;
  if (options.categoryName !== undefined) {
    const category = findCategory(store, options.categoryName) ?? addCategory(store, options.categoryName, options.now);
    categoryId = category.id;
  }
  const createdAt = options.now.toISOString();
  let imported = 0;
  let duplicates = 0;
  for (const row of rows) {
    const key = dedupeKey(row.date, row.amountMinor, row.description);
    const seen = store.transactions.some(
      (transaction) => transaction.accountId === account.id && transaction.dedupeKey === key,
    );
    if (seen) {
      duplicates += 1;
      continue;
    }
    store.transactions.push({
      id: randomUUID(),
      date: row.date,
      accountId: account.id,
      // A category only makes sense for outflows; inflows stay as income.
      categoryId: row.amountMinor < 0 ? categoryId : null,
      description: row.description,
      amountMinor: row.amountMinor,
      note: null,
      source: 'import',
      dedupeKey: key,
      createdAt,
    });
    imported += 1;
  }
  return { imported, duplicates, skipped, accountName: account.name };
}

export interface CategoryReport {
  name: string;
  assignedMinor: number;
  spentMinor: number;
  availableMinor: number;
}

export interface MonthReport {
  month: string;
  incomeMinor: number;
  outflowMinor: number;
  netMinor: number;
  savingsRate: number | null;
  assignedMinor: number;
  envelopeSpentMinor: number;
  readyToAssignMinor: number;
  overspent: CategoryReport[];
  categories: CategoryReport[];
}

export function monthlyReport(store: Store, month: string): MonthReport {
  assertMonth(month);
  let income = 0;
  let outflow = 0;
  for (const transaction of store.transactions) {
    if (transaction.accountId === null) continue; // cash flow comes from bank activity
    if (monthOf(transaction.date) !== month) continue;
    if (transaction.amountMinor > 0) income += transaction.amountMinor;
    else outflow += -transaction.amountMinor;
  }
  const categories: CategoryReport[] = envelopeRows(store, month).map((row) => ({
    name: row.category.name,
    assignedMinor: row.assignedMinor,
    spentMinor: row.spentMinor,
    availableMinor: row.availableMinor,
  }));
  let assigned = 0;
  let envelopeSpent = 0;
  for (const row of categories) {
    assigned += row.assignedMinor;
    envelopeSpent += row.spentMinor;
  }
  const net = income - outflow;
  const savingsRate = income > 0 ? Math.round((net / income) * 10000) / 10000 : null;
  return {
    month,
    incomeMinor: income,
    outflowMinor: outflow,
    netMinor: net,
    savingsRate,
    assignedMinor: assigned,
    envelopeSpentMinor: envelopeSpent,
    readyToAssignMinor: readyToAssign(store, month),
    overspent: categories.filter((row) => row.availableMinor < 0),
    categories,
  };
}

export interface AgeOfMoneySummary {
  ageOfMoneyDays: number | null;
  daysOfBuffering: number | null;
  cashOnHandMinor: number;
  averageDailyOutflowMinor: number;
  windowDays: number;
}

const BUFFERING_WINDOW_DAYS = 90;

/**
 * Age of money: FIFO-match each imported outflow against the oldest imported
 * inflow (or account opening balance) and average how long those dollars sat.
 * Days of buffering: cash on hand divided by the average daily outflow over
 * the recent window. Manual `spend` entries are envelope bookkeeping and do
 * not move cash, so they are not part of either number.
 */
export function ageOfMoney(store: Store, now: Date): AgeOfMoneySummary {
  const today = todayIso(now);
  let cashOnHand = 0;
  for (const account of store.accounts) cashOnHand += accountBalance(store, account.id);

  const lots: Array<{ date: string; remaining: number }> = [];
  for (const account of store.accounts) {
    if (account.openingBalanceMinor > 0) {
      lots.push({ date: account.openingDate, remaining: account.openingBalanceMinor });
    }
  }
  for (const transaction of store.transactions) {
    if (transaction.accountId !== null && transaction.amountMinor > 0) {
      lots.push({ date: transaction.date, remaining: transaction.amountMinor });
    }
  }
  lots.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const outflows = store.transactions
    .filter((transaction) => transaction.accountId !== null && transaction.amountMinor < 0)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  let weightedDays = 0;
  let matchedMinor = 0;
  for (const outflow of outflows) {
    let need = -outflow.amountMinor;
    while (need > 0 && lots.length > 0) {
      const lot = lots[0];
      const take = Math.min(need, lot.remaining);
      weightedDays += take * Math.max(0, daysBetween(lot.date, outflow.date));
      matchedMinor += take;
      lot.remaining -= take;
      need -= take;
      if (lot.remaining === 0) lots.shift();
    }
    if (need > 0) matchedMinor += need; // unfunded outflow counts as zero days old
  }
  const ageOfMoneyDays = matchedMinor > 0 ? Math.round((weightedDays / matchedMinor) * 10) / 10 : null;

  const allDates: string[] = store.accounts.map((account) => account.openingDate);
  for (const transaction of store.transactions) allDates.push(transaction.date);
  const earliest = allDates.length > 0 ? allDates.reduce((a, b) => (a < b ? a : b)) : today;
  const cutoff = addDays(today, -BUFFERING_WINDOW_DAYS);
  const windowStart = earliest > cutoff ? earliest : cutoff;
  const windowDays = Math.max(1, Math.min(BUFFERING_WINDOW_DAYS, daysBetween(windowStart, today) + 1));
  let windowOutflow = 0;
  for (const transaction of store.transactions) {
    // Manual spend entries are envelope bookkeeping: no cash left the account.
    if (transaction.accountId === null) continue;
    if (transaction.amountMinor < 0 && transaction.date >= windowStart && transaction.date <= today) {
      windowOutflow += -transaction.amountMinor;
    }
  }
  const rawAverage = windowOutflow / windowDays;
  const daysOfBuffering = rawAverage > 0 ? Math.max(0, Math.floor(cashOnHand / rawAverage)) : null;

  return {
    ageOfMoneyDays,
    daysOfBuffering,
    cashOnHandMinor: cashOnHand,
    averageDailyOutflowMinor: Math.round(rawAverage),
    windowDays,
  };
}
