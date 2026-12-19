/**
 * Backup and spreadsheet output. JSON is the whole store plus an export
 * timestamp; CSV is one row per ledger transaction with names resolved.
 */

import { formatAmountPlain } from './money.ts';
import type { Store } from './store.ts';

export interface JsonExport {
  schemaVersion: number;
  exportedAt: string;
  currency: Store['currency'];
  accounts: Store['accounts'];
  categories: Store['categories'];
  assignments: Store['assignments'];
  transactions: Store['transactions'];
}

export function exportJson(store: Store, now: Date): string {
  const payload: JsonExport = {
    schemaVersion: store.schemaVersion,
    exportedAt: now.toISOString(),
    currency: store.currency,
    accounts: store.accounts,
    categories: store.categories,
    assignments: store.assignments,
    transactions: store.transactions,
  };
  return JSON.stringify(payload, null, 2);
}

export function csvField(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`;
  return value;
}

export function exportCsv(store: Store): string {
  const accountNames = new Map(store.accounts.map((account) => [account.id, account.name] as const));
  const categoryNames = new Map(store.categories.map((category) => [category.id, category.name] as const));
  const lines = ['date,account,description,amount,category,note'];
  const sorted = [...store.transactions].sort((a, b) =>
    a.date === b.date ? a.createdAt.localeCompare(b.createdAt) : a.date.localeCompare(b.date),
  );
  for (const transaction of sorted) {
    lines.push(
      [
        transaction.date,
        csvField(transaction.accountId ? (accountNames.get(transaction.accountId) ?? '') : ''),
        csvField(transaction.description),
        formatAmountPlain(transaction.amountMinor),
        csvField(transaction.categoryId ? (categoryNames.get(transaction.categoryId) ?? '') : ''),
        csvField(transaction.note ?? ''),
      ].join(','),
    );
  }
  return `${lines.join('\n')}\n`;
}
