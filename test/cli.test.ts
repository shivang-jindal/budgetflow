import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

interface CliResult {
  status: number;
  stdout: string;
  stderr: string;
}

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'budgetflow-cli-'));
}

function cli(home: string, ...args: string[]): CliResult {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, BUDGETFLOW_HOME: home },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function thisMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

test('--help prints usage and exits 0', () => {
  const result = cli(tempHome(), '--help');
  assert.equal(result.status, 0);
  assert.match(result.stdout, /budgetflow - zero-based envelope budgeting/);
  assert.match(result.stdout, /import <csv>/);
});

test('--version prints a semver version', () => {
  const result = cli(tempHome(), '--version');
  assert.equal(result.status, 0);
  assert.match(result.stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test('an unknown command is a usage error', () => {
  const result = cli(tempHome(), 'frobnicate');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown command/);
});

test('an unknown flag is a usage error', () => {
  const result = cli(tempHome(), 'list', '--nope');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /Unknown flag --nope/);
});

test('a full budget flow works end to end', () => {
  const home = tempHome();
  const month = thisMonth();
  assert.equal(cli(home, 'accounts', 'add', 'Checking', '--balance', '1200').status, 0);
  assert.equal(cli(home, 'categories', 'add', 'Groceries', '--budget', '300', '--month', month).status, 0);
  assert.equal(cli(home, 'assign', 'Groceries', '50', '--month', month).status, 0);
  assert.equal(cli(home, 'spend', 'Groceries', '42.17', '--note', 'Weekly shop').status, 0);

  const list = cli(home, 'list', '--month', month);
  assert.equal(list.status, 0);
  assert.match(list.stdout, /Groceries/);
  assert.match(list.stdout, /\$307\.83/);
  assert.match(list.stdout, /Ready to assign: \$850\.00/);

  const report = cli(home, 'report', '--month', month, '--json');
  assert.equal(report.status, 0);
  const parsed = JSON.parse(report.stdout);
  assert.equal(parsed.month, month);
  assert.equal(parsed.assignedMinor, 35000);
  assert.equal(parsed.envelopeSpentMinor, 4217);
});

test('importing the same file twice through the CLI reports duplicates', () => {
  const home = tempHome();
  const csvPath = fileURLToPath(new URL('./fixtures/bank-simple.csv', import.meta.url));
  const first = cli(home, 'import', csvPath, '--account', 'Checking');
  assert.equal(first.status, 0);
  assert.match(first.stdout, /Imported 4 transactions/);
  const second = cli(home, 'import', csvPath, '--account', 'Checking');
  assert.equal(second.status, 0);
  assert.match(second.stdout, /Imported 0 transactions/);
  assert.match(second.stdout, /4 duplicates/);
});

test('import with unusual headers suggests column flags', () => {
  const home = tempHome();
  const csvPath = fileURLToPath(new URL('./fixtures/bank-weird-headers.csv', import.meta.url));
  const failed = cli(home, 'import', csvPath);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /--date-col/);
  const ok = cli(home, 'import', csvPath, '--date-col', 'When', '--desc-col', 'Who', '--amount-col', 'How much');
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /Imported 1 transaction/);
});

test('reconcile exits 0 when balances match and 1 with a difference', () => {
  const home = tempHome();
  cli(home, 'accounts', 'add', 'Checking', '--balance', '1200');
  const match = cli(home, 'reconcile', 'Checking', '--balance', '1200');
  assert.equal(match.status, 0);
  assert.match(match.stdout, /reconciled/);
  const mismatch = cli(home, 'reconcile', 'Checking', '--balance', '1234.56');
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stdout, /\+\$34\.56/);
});

test('export needs exactly one output flag', () => {
  const home = tempHome();
  assert.equal(cli(home, 'export').status, 2);
  assert.equal(cli(home, 'export', '--csv', '--json').status, 2);
  const csv = cli(home, 'export', '--csv');
  assert.equal(csv.status, 0);
  assert.match(csv.stdout, /^date,account,description,amount,category,note/);
  const json = cli(home, 'export', '--json');
  assert.equal(json.status, 0);
  assert.equal(JSON.parse(json.stdout).schemaVersion, 1);
});

test('config changes the currency used everywhere', () => {
  const home = tempHome();
  assert.equal(cli(home, 'config', '--currency', '€', '--code', 'EUR').status, 0);
  const added = cli(home, 'accounts', 'add', 'Checking', '--balance', '10');
  assert.match(added.stdout, /€10\.00/);
  const shown = cli(home, 'config');
  assert.match(shown.stdout, /Currency: € \(EUR\)/);
});

test('a corrupt store is reported and left untouched', () => {
  const home = tempHome();
  const file = path.join(home, 'budgetflow.json');
  fs.writeFileSync(file, '{ nope');
  const result = cli(home, 'accounts', 'list');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ nope');
});
