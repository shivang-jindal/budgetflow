#!/usr/bin/env node
/**
 * budgetflow CLI: argument parsing and command dispatch. Everything that
 * touches money lives in the domain modules; this file only wires flags to
 * them and turns errors into exit codes (0 ok, 1 findings, 2 usage error).
 */

import { readFileSync, writeFileSync } from 'node:fs';
import {
  BudgetError,
  accountBalance,
  addAccount,
  addCategory,
  ageOfMoney,
  assignAmount,
  envelopeRows,
  importBankRows,
  monthlyReport,
  readyToAssign,
  reconcileAccount,
  recordSpend,
  renameCategory,
  requireCategory,
} from './budget.ts';
import type { ColumnOverrides } from './csv.ts';
import { CsvError, parseBankRows, parseCsv, resolveMapping } from './csv.ts';
import { currentMonth, isValidMonth } from './dates.ts';
import { exportCsv, exportJson } from './export.ts';
import { MoneyError, formatMoney, formatSignedMoney, parseMoney } from './money.ts';
import { renderReportHtml } from './report-html.ts';
import {
  StoreError,
  configureStorage,
  convertStore,
  loadStore,
  requirePassphrase,
  resolveHome,
  saveStore,
  storePath,
} from './store.ts';
import { renderEnvelopeTable, renderReport } from './render.ts';
import { confirm, PASSPHRASE_ENV, promptPassphrase } from './passphrase.ts';

class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}

const HELP = `budgetflow - zero-based envelope budgeting in your terminal

Usage:
  budgetflow <command> [options]

Commands:
  accounts add <name> [--balance <amount>]      Create an account with an opening balance
  accounts list                                Show accounts and their balances
  categories add <name> [--budget <amount>] [--month <YYYY-MM>]
                                               Create a category, optionally assigning a budget
  categories rename <old> <new>                Rename an envelope (its history stays attached)
  import <csv> [--account <name>] [--category <name>] [--day-first]
                                               Import a bank CSV (repeat imports are deduped)
  assign <category> <amount> [--month <YYYY-MM>]
                                               Move money into (or out of) an envelope
  spend <category> <amount> [--note <text>]     Record an outflow from an envelope
  list [--month <YYYY-MM>]                      Envelope table: assigned / spent / available
  report [--month <YYYY-MM>] [--json | --html [--out <file>]]
                                               Income, outflows, overspent categories, savings rate
  reconcile <account> --balance <amount>        Compare the ledger with a statement balance
  age-of-money                                 Age of money and days of buffering
  export --csv | --json                        Dump the ledger for backup or spreadsheets
  config [--currency <symbol>] [--code <code>] Show or change currency settings
  encrypt [--yes]                              Encrypt the store file at rest
  decrypt [--yes]                              Convert the store file back to plain JSON

Import column mapping:
  --date-col, --desc-col, --amount-col, --debit-col, --credit-col <header>
  Columns are auto-detected from common bank headers; pass these when a bank
  uses unusual names. Dates understood: YYYY-MM-DD, YYYY/MM/DD and MM/DD/YYYY.
  --day-first reads slashed dates as DD/MM/YYYY instead.

Global:
  --help, -h      Show this help
  --version, -v   Print the version

Storage:
  Data lives in BUDGETFLOW_HOME (default: ~/.budgetflow) as one JSON file,
  written atomically with a schema version. Set NEX_BUDGETFLOW_PASSPHRASE to
  encrypt that file at rest (AES-256-GCM); encrypt/decrypt convert an existing
  file and keep the original as <file>.bak.

Exit codes:
  0 success   1 findings (e.g. a reconciliation difference)   2 usage error

Examples:
  budgetflow accounts add "Checking" --balance 1200
  budgetflow categories add "Groceries" --budget 300
  budgetflow import statement.csv --account Checking
  budgetflow assign Groceries 50
  budgetflow spend Groceries 42.17 --note "Weekly shop"
  budgetflow list
  budgetflow report --json
  budgetflow reconcile Checking --balance 1234.56`;

const VALUE_FLAGS = new Set([
  'account',
  'balance',
  'budget',
  'month',
  'note',
  'category',
  'currency',
  'code',
  'out',
  'date-col',
  'desc-col',
  'amount-col',
  'debit-col',
  'credit-col',
]);

const BOOLEAN_FLAGS = new Set(['help', 'version', 'json', 'csv', 'html', 'day-first', 'yes']);

interface Args {
  positionals: string[];
  flags: Record<string, string | true>;
}

function parseArgs(argv: string[]): Args {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (arg === '-v') {
      flags.version = true;
      continue;
    }
    if (arg.startsWith('--')) {
      let name = arg.slice(2);
      let value: string | undefined;
      const equals = name.indexOf('=');
      if (equals !== -1) {
        value = name.slice(equals + 1);
        name = name.slice(0, equals);
      }
      if (BOOLEAN_FLAGS.has(name)) {
        if (value !== undefined) throw new UsageError(`Flag --${name} does not take a value.`);
        flags[name] = true;
        continue;
      }
      if (VALUE_FLAGS.has(name)) {
        if (value === undefined) {
          const next = argv[i + 1];
          if (next === undefined || next.startsWith('--')) {
            throw new UsageError(`Flag --${name} needs a value, e.g. --${name} <value>.`);
          }
          value = next;
          i += 1;
        }
        flags[name] = value;
        continue;
      }
      throw new UsageError(`Unknown flag --${name}. Run "budgetflow --help" to see available flags.`);
    }
    if (arg.startsWith('-') && arg !== '-' && !/^-\d/.test(arg)) {
      throw new UsageError(`Unknown flag ${arg}. Run "budgetflow --help" to see available flags.`);
    }
    positionals.push(arg);
  }
  return { positionals, flags };
}

function flagValue(args: Args, name: string): string | undefined {
  const value = args.flags[name];
  return typeof value === 'string' ? value : undefined;
}

function resolveMonth(args: Args): string {
  const raw = flagValue(args, 'month');
  if (raw === undefined) return currentMonth(new Date());
  if (!isValidMonth(raw)) throw new UsageError(`Invalid month "${raw}". Use YYYY-MM, e.g. 2026-12.`);
  return raw;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

function version(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function cmdAccounts(args: Args): number {
  const action = args.positionals[1];
  const home = resolveHome();
  const store = loadStore(home);
  if (action === 'add') {
    const name = args.positionals[2];
    if (!name) throw new UsageError('Missing account name. Usage: budgetflow accounts add <name> [--balance <amount>]');
    const balanceRaw = flagValue(args, 'balance');
    const balance = balanceRaw === undefined ? 0 : parseMoney(balanceRaw);
    const account = addAccount(store, name, balance, new Date());
    saveStore(home, store);
    console.log(`Added account "${account.name}" with opening balance ${formatMoney(balance, store.currency)}.`);
    return 0;
  }
  if (action === 'list' || action === undefined) {
    if (store.accounts.length === 0) {
      console.log('No accounts yet. Add one with: budgetflow accounts add "Checking" --balance 1200');
      return 0;
    }
    const rows = store.accounts.map((account) => [
      account.name,
      formatMoney(accountBalance(store, account.id), store.currency),
    ]);
    const width = Math.max(...rows.map((row) => row[0].length));
    console.log('Accounts');
    for (const [name, balance] of rows) {
      console.log(`${name.padEnd(width)}  ${balance.padStart(12)}`);
    }
    return 0;
  }
  throw new UsageError(`Unknown accounts action "${action}". Use "accounts add" or "accounts list".`);
}

function cmdCategories(args: Args): number {
  const action = args.positionals[1];
  const home = resolveHome();
  const store = loadStore(home);
  if (action === 'add') {
    const name = args.positionals[2];
    if (!name) throw new UsageError('Missing category name. Usage: budgetflow categories add <name> [--budget <amount>]');
    const category = addCategory(store, name, new Date());
    const budgetRaw = flagValue(args, 'budget');
    let message = `Added category "${category.name}".`;
    if (budgetRaw !== undefined) {
      const amount = parseMoney(budgetRaw);
      if (amount < 0) throw new UsageError('--budget must be zero or positive.');
      const month = resolveMonth(args);
      assignAmount(store, category, amount, month);
      message = `Added category "${category.name}" and assigned ${formatMoney(amount, store.currency)} for ${month}.`;
    }
    saveStore(home, store);
    console.log(message);
    return 0;
  }
  if (action === 'rename') {
    const oldName = args.positionals[2];
    const newName = args.positionals[3];
    if (!oldName || !newName) {
      throw new UsageError('Missing names. Usage: budgetflow categories rename <old> <new>');
    }
    const category = renameCategory(store, oldName, newName);
    saveStore(home, store);
    console.log(`Renamed category to "${category.name}". Its history stays attached.`);
    return 0;
  }
  throw new UsageError(`Unknown categories action "${action ?? ''}". Use "categories add" or "categories rename".`);
}

function cmdImport(args: Args): number {
  const csvPath = args.positionals[1];
  if (!csvPath) throw new UsageError('Missing CSV path. Usage: budgetflow import <csv> [--account <name>]');
  const home = resolveHome();
  const store = loadStore(home);
  let text: string;
  try {
    text = readFileSync(csvPath, 'utf8');
  } catch (error) {
    throw new BudgetError(`Could not read CSV file "${csvPath}": ${errorMessage(error)}. Check the path and try again.`);
  }
  const table = parseCsv(text);
  const overrides: ColumnOverrides = {};
  const mappingFlags: Array<[keyof ColumnOverrides, string]> = [
    ['date', 'date-col'],
    ['description', 'desc-col'],
    ['amount', 'amount-col'],
    ['debit', 'debit-col'],
    ['credit', 'credit-col'],
  ];
  for (const [key, flag] of mappingFlags) {
    const value = flagValue(args, flag);
    if (value !== undefined) overrides[key] = value;
  }
  const mapping = resolveMapping(table.header, overrides);
  const parsed = parseBankRows(table, mapping, { dayFirst: args.flags['day-first'] === true });
  const accountName = flagValue(args, 'account') ?? 'Imported';
  const categoryName = flagValue(args, 'category');
  const summary = importBankRows(store, parsed.rows, parsed.skipped, { accountName, categoryName, now: new Date() });
  saveStore(home, store);
  const parts = [
    `Imported ${plural(summary.imported, 'transaction')} into "${summary.accountName}"`,
    plural(summary.duplicates, 'duplicate'),
  ];
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped (no amount)`);
  console.log(`${parts.join(', ')}.`);
  return 0;
}

function cmdAssign(args: Args): number {
  const categoryName = args.positionals[1];
  const amountRaw = args.positionals[2];
  if (!categoryName || amountRaw === undefined) {
    throw new UsageError('Missing arguments. Usage: budgetflow assign <category> <amount> [--month YYYY-MM]');
  }
  const month = resolveMonth(args);
  const home = resolveHome();
  const store = loadStore(home);
  const category = requireCategory(store, categoryName);
  const amount = parseMoney(amountRaw);
  const assignment = assignAmount(store, category, amount, month);
  saveStore(home, store);
  console.log(
    `Assigned ${formatMoney(amount, store.currency)} to "${category.name}" for ${month} (total assigned: ${formatMoney(assignment.amountMinor, store.currency)}).`,
  );
  return 0;
}

function cmdSpend(args: Args): number {
  const categoryName = args.positionals[1];
  const amountRaw = args.positionals[2];
  if (!categoryName || amountRaw === undefined) {
    throw new UsageError('Missing arguments. Usage: budgetflow spend <category> <amount> [--note <text>]');
  }
  const home = resolveHome();
  const store = loadStore(home);
  const category = requireCategory(store, categoryName);
  const amount = parseMoney(amountRaw);
  if (amount <= 0) throw new UsageError('Spend amount must be positive; it is recorded as an outflow.');
  const note = flagValue(args, 'note');
  recordSpend(store, category, amount, note, new Date());
  saveStore(home, store);
  console.log(`Recorded ${formatMoney(amount, store.currency)} spend in "${category.name}"${note ? ` (${note})` : ''}.`);
  return 0;
}

function cmdList(args: Args): number {
  const month = resolveMonth(args);
  const store = loadStore(resolveHome());
  const rows = envelopeRows(store, month);
  console.log(renderEnvelopeTable(rows, month, store.currency, readyToAssign(store, month)));
  return 0;
}

function cmdReport(args: Args): number {
  const month = resolveMonth(args);
  const store = loadStore(resolveHome());
  const report = monthlyReport(store, month);
  const wantsJson = args.flags.json === true;
  const wantsHtml = args.flags.html === true;
  if (wantsJson && wantsHtml) throw new UsageError('Choose one of --json or --html.');
  if (wantsJson) {
    if (flagValue(args, 'out') !== undefined) throw new UsageError('--out only applies to --html.');
    console.log(JSON.stringify(report, null, 2));
  } else if (wantsHtml) {
    const html = renderReportHtml(report, store.currency);
    const out = flagValue(args, 'out');
    if (out === undefined || out === '-') {
      process.stdout.write(html);
    } else {
      writeFileSync(out, html);
      console.log(`Wrote HTML report for ${month} to ${out}.`);
    }
  } else {
    console.log(renderReport(report, store.currency));
  }
  return 0;
}

function cmdReconcile(args: Args): number {
  const accountName = args.positionals[1];
  if (!accountName) {
    throw new UsageError('Missing account name. Usage: budgetflow reconcile <account> --balance <amount>');
  }
  const balanceRaw = flagValue(args, 'balance');
  if (balanceRaw === undefined) {
    throw new UsageError('Missing --balance. Usage: budgetflow reconcile <account> --balance <amount>');
  }
  const actual = parseMoney(balanceRaw);
  const store = loadStore(resolveHome());
  const result = reconcileAccount(store, accountName, actual);
  console.log(result.account.name);
  console.log(`  Ledger balance:  ${formatMoney(result.expectedMinor, store.currency)}`);
  console.log(`  Statement:       ${formatMoney(result.actualMinor, store.currency)}`);
  if (result.differenceMinor === 0) {
    console.log(`  Difference:      ${formatMoney(0, store.currency)} - reconciled.`);
    return 0;
  }
  const direction = result.differenceMinor > 0 ? 'statement is higher' : 'statement is lower';
  console.log(`  Difference:      ${formatSignedMoney(result.differenceMinor, store.currency)} (${direction})`);
  return 1;
}

function cmdAgeOfMoney(): number {
  const store = loadStore(resolveHome());
  const summary = ageOfMoney(store, new Date());
  const lines = [
    `Age of money: ${summary.ageOfMoneyDays === null ? 'not enough history yet' : `${summary.ageOfMoneyDays} days`}`,
    `Days of buffering: ${summary.daysOfBuffering === null ? 'not enough spending history yet' : `${summary.daysOfBuffering} days`}`,
    `Cash on hand: ${formatMoney(summary.cashOnHandMinor, store.currency)}`,
    `Average daily outflow: ${formatMoney(summary.averageDailyOutflowMinor, store.currency)} (last ${summary.windowDays} days)`,
  ];
  console.log(lines.join('\n'));
  return 0;
}

function cmdExport(args: Args): number {
  const wantsCsv = args.flags.csv === true;
  const wantsJson = args.flags.json === true;
  if (wantsCsv === wantsJson) {
    throw new UsageError('Pass exactly one of --csv or --json. Usage: budgetflow export --csv | --json');
  }
  const store = loadStore(resolveHome());
  if (wantsCsv) {
    process.stdout.write(exportCsv(store));
  } else {
    process.stdout.write(`${exportJson(store, new Date())}\n`);
  }
  return 0;
}

function cmdConfig(args: Args): number {
  const home = resolveHome();
  const store = loadStore(home);
  const symbol = flagValue(args, 'currency');
  const code = flagValue(args, 'code');
  let changed = false;
  if (symbol !== undefined) {
    if (symbol.trim() === '') throw new UsageError('--currency cannot be empty.');
    store.currency.symbol = symbol.trim();
    changed = true;
  }
  if (code !== undefined) {
    const clean = code.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(clean)) throw new UsageError('--code must be a three-letter currency code, e.g. USD or EUR.');
    store.currency.code = clean;
    changed = true;
  }
  if (changed) saveStore(home, store);
  console.log(`Currency: ${store.currency.symbol} (${store.currency.code})`);
  return 0;
}

function cmdConvert(args: Args, direction: 'encrypt' | 'decrypt'): number {
  const home = resolveHome();
  const file = storePath(home);
  // Resolve the passphrase first: no point asking for confirmation without a key.
  requirePassphrase();
  const verb = direction === 'encrypt' ? 'Encrypt' : 'Decrypt';
  if (
    args.flags.yes !== true &&
    !(process.stdin.isTTY && confirm(`${verb} ${file}? The original is kept as ${file}.bak. [y/N] `))
  ) {
    throw new UsageError('Aborted, nothing changed (pass --yes to convert without confirmation).');
  }
  const result = convertStore(home, direction);
  if (result === 'missing') {
    console.log('No store file yet; nothing to convert.');
    return 0;
  }
  if (result === 'already') {
    console.log(direction === 'encrypt' ? 'The store is already encrypted.' : 'The store is already plain JSON.');
    return 0;
  }
  console.log(`${direction === 'encrypt' ? 'Encrypted' : 'Decrypted'} ${file} (original kept as ${file}.bak).`);
  return 0;
}

export function run(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  configureStorage({
    passphrase: env[PASSPHRASE_ENV]?.trim() || undefined,
    prompt: promptPassphrase,
    stdinIsTTY: Boolean(process.stdin.isTTY),
  });
  try {
    const args = parseArgs(argv);
    if (args.flags.version === true) {
      console.log(version());
      return 0;
    }
    if (args.flags.help === true || args.positionals.length === 0) {
      console.log(HELP);
      return 0;
    }
    const command = args.positionals[0];
    switch (command) {
      case 'help':
        console.log(HELP);
        return 0;
      case 'accounts':
        return cmdAccounts(args);
      case 'categories':
        return cmdCategories(args);
      case 'import':
        return cmdImport(args);
      case 'assign':
        return cmdAssign(args);
      case 'spend':
        return cmdSpend(args);
      case 'list':
        return cmdList(args);
      case 'report':
        return cmdReport(args);
      case 'reconcile':
        return cmdReconcile(args);
      case 'age-of-money':
        return cmdAgeOfMoney();
      case 'export':
        return cmdExport(args);
      case 'config':
        return cmdConfig(args);
      case 'encrypt':
        return cmdConvert(args, 'encrypt');
      case 'decrypt':
        return cmdConvert(args, 'decrypt');
      default:
        throw new UsageError(`Unknown command "${command}". Run "budgetflow --help" for the command list.`);
    }
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(`error: ${error.message}`);
      return 2;
    }
    if (
      error instanceof BudgetError ||
      error instanceof StoreError ||
      error instanceof CsvError ||
      error instanceof MoneyError
    ) {
      console.error(`error: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) {
  process.exitCode = run(process.argv.slice(2));
}
