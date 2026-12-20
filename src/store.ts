/**
 * The local JSON store. One file under BUDGETFLOW_HOME, written atomically
 * (temp file + fsync + rename) and tagged with a schema version so a newer
 * file is never silently mangled by an older CLI.
 *
 * With a passphrase configured the file is encrypted at rest (AES-256-GCM)
 * and read back transparently. Without one it stays plain JSON.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Currency } from './money.ts';
import { DEFAULT_CURRENCY } from './money.ts';
import { decryptBytes, encryptBytes, isEncrypted } from './crypto.ts';
import { PASSPHRASE_ENV } from './passphrase.ts';

export const SCHEMA_VERSION = 1;
export const STORE_FILENAME = 'budgetflow.json';

/** Encryption settings for this process. */
export interface StorageOptions {
  /** Encrypt every write and decrypt every read when set. */
  passphrase?: string;
  /** Ask for a passphrase on a terminal when one is needed. */
  prompt?: (question: string) => string;
  stdinIsTTY?: boolean;
}

/** What a conversion did to the store file. */
export type Conversion = 'converted' | 'already' | 'missing';

let storage: StorageOptions = {};

/** Configure encryption once per process (the CLI does it in run(); tests reset it). */
export function configureStorage(options: StorageOptions): void {
  storage = options;
}

/** Whether writes are encrypted at rest. */
export function storageEncrypted(): boolean {
  return storage.passphrase !== undefined;
}

/**
 * The passphrase to use, asking on a terminal when none is configured.
 * Throws rather than guessing when there is no way to ask.
 */
export function requirePassphrase(): string {
  if (storage.passphrase !== undefined) return storage.passphrase;
  if (storage.prompt !== undefined && storage.stdinIsTTY) {
    const answer = storage.prompt('passphrase: ');
    if (answer.length > 0) {
      storage = { ...storage, passphrase: answer };
      return answer;
    }
  }
  throw new StoreError(
    `no passphrase: set ${PASSPHRASE_ENV}${storage.stdinIsTTY ? ' or type one at the prompt' : ''}`,
  );
}

/** Decode the store file, failing closed on encryption errors. */
function decodeStore(data: Buffer, file: string): string {
  if (!isEncrypted(data)) {
    if (storage.passphrase !== undefined) {
      throw new StoreError(
        `${file} is not encrypted but ${PASSPHRASE_ENV} is set. Run "budgetflow encrypt" first, or unset it.`,
      );
    }
    return data.toString('utf8');
  }
  try {
    return decryptBytes(data, requirePassphrase()).toString('utf8');
  } catch (error) {
    throw new StoreError(`${file}: ${messageOf(error)}`);
  }
}

/** Encode the store file, encrypting when a passphrase is configured. */
function encodeStore(text: string): Buffer {
  if (storage.passphrase === undefined) return Buffer.from(text, 'utf8');
  return encryptBytes(Buffer.from(text, 'utf8'), storage.passphrase);
}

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
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return defaultStore();
    }
    throw new StoreError(
      `Could not read ${file}: ${messageOf(error)}. Check that BUDGETFLOW_HOME points at a readable folder.`,
    );
  }
  const text = decodeStore(data, file);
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
  writeStoreFile(home, encodeStore(`${JSON.stringify(store, null, 2)}\n`));
}

/**
 * Convert the store file to or from encrypted form, keeping the original as
 * <file>.bak. Never overwrites an existing backup - it is never deleted.
 */
export function convertStore(home: string, direction: 'encrypt' | 'decrypt'): Conversion {
  const file = storePath(home);
  let data: Buffer;
  try {
    data = fs.readFileSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw new StoreError(`Could not read ${file}: ${messageOf(error)}.`);
  }
  const encrypted = isEncrypted(data);
  if ((direction === 'encrypt') === encrypted) return 'already';

  let contents: Buffer;
  if (direction === 'encrypt') {
    contents = encryptBytes(data, requirePassphrase());
  } else {
    try {
      contents = decryptBytes(data, requirePassphrase());
    } catch (error) {
      throw new StoreError(`${file}: ${messageOf(error)}`);
    }
  }

  const backup = `${file}.bak`;
  if (fs.existsSync(backup)) {
    throw new StoreError(`Backup already exists: ${backup}. Move it away first - it is never deleted automatically.`);
  }
  fs.renameSync(file, backup);
  try {
    writeStoreFile(home, contents);
  } catch (error) {
    // Put the original back rather than leaving it only in the .bak.
    fs.renameSync(backup, file);
    throw error;
  }
  return 'converted';
}

/** Atomic write of already-encoded store bytes (temp file + fsync + rename). */
function writeStoreFile(home: string, data: Buffer): void {
  fs.mkdirSync(home, { recursive: true });
  const file = storePath(home);
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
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
