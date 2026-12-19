/**
 * The local JSON store. One file under BUDGETFLOW_HOME, written atomically
 * (temp file + fsync + rename) and tagged with a schema version so a newer
 * file is never silently mangled by an older CLI.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Currency } from './money.ts';
import { DEFAULT_CURRENCY } from './money.ts';

export const SCHEMA_VERSION = 1;
export const STORE_FILENAME = 'budgetflow.json';

export interface Account {
  id: string;
  name: string;
  openingBalanceMinor: number;
  openingDate: string;
  createdAt: string;
}

export interface Category {
  id: string;
  name: string;
  createdAt: string;
}

export type TransactionSource = 'import' | 'spend';

export interface LedgerTransaction {
  id: string;
  date: string;
  accountId: string | null;
  categoryId: string | null;
  description: string;
  amountMinor: number;
  note: string | null;
  source: TransactionSource;
  dedupeKey: string | null;
  createdAt: string;
}

export interface Assignment {
  month: string;
  categoryId: string;
  amountMinor: number;
}

export interface Store {
  schemaVersion: number;
  currency: Currency;
  accounts: Account[];
  categories: Category[];
  transactions: LedgerTransaction[];
  assignments: Assignment[];
}

export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoreError';
  }
}

export function defaultStore(): Store {
  return {
    schemaVersion: SCHEMA_VERSION,
    currency: { ...DEFAULT_CURRENCY },
    accounts: [],
    categories: [],
    transactions: [],
    assignments: [],
  };
}

export function resolveHome(env: Record<string, string | undefined> = process.env): string {
  const override = env.BUDGETFLOW_HOME?.trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.budgetflow');
}

export function storePath(home: string): string {
  return path.join(home, STORE_FILENAME);
}

export function loadStore(home: string): Store {
  const file = storePath(home);
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultStore();
    }
    throw new StoreError(
      `Could not read ${file}: ${messageOf(error)}. Check that BUDGETFLOW_HOME points at a readable folder.`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new StoreError(
      `${file} is not valid JSON. Fix it by hand or move it aside - budgetflow never overwrites a store it cannot read.`,
    );
  }
  return validateStore(value, file);
}

function validateStore(value: unknown, file: string): Store {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new StoreError(
      `${file} is corrupt: expected a JSON object at the top level. Move it aside and budgetflow will start a fresh store.`,
    );
  }
  const candidate = value as Partial<Store> & { schemaVersion?: unknown };
  const schemaVersion = candidate.schemaVersion;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion) || schemaVersion < 1) {
    throw new StoreError(
      `${file} is corrupt: missing or invalid "schemaVersion". Move it aside and budgetflow will start a fresh store.`,
    );
  }
  if (schemaVersion > SCHEMA_VERSION) {
    throw new StoreError(
      `${file} was written by a newer budgetflow (schema v${schemaVersion}; this build supports v${SCHEMA_VERSION}). Upgrade budgetflow or restore an older copy of the file.`,
    );
  }
  const problems: string[] = [];
  if (typeof candidate.currency?.symbol !== 'string' || typeof candidate.currency?.code !== 'string') {
    problems.push('"currency" must have string "symbol" and "code"');
  }
  for (const key of ['accounts', 'categories', 'transactions', 'assignments'] as const) {
    if (!Array.isArray(candidate[key])) {
      problems.push(`"${key}" must be an array`);
    }
  }
  if (problems.length > 0) {
    throw new StoreError(
      `${file} is corrupt: ${problems.join('; ')}. budgetflow never overwrites a corrupt store - fix the file or move it aside.`,
    );
  }
  return candidate as Store;
}

export function saveStore(home: string, store: Store): void {
  fs.mkdirSync(home, { recursive: true });
  const file = storePath(home);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const data = `${JSON.stringify(store, null, 2)}\n`;
  let fd: number | undefined;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
  } catch (error) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Already closing due to the original failure; nothing useful to do.
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      // Temp file may not exist; the original error is the one worth reporting.
    }
    throw new StoreError(
      `Could not save ${file}: ${messageOf(error)}. Check that the folder exists and is writable.`,
    );
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
