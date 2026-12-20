import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { MonthReport } from '../src/budget.ts';
import { DEFAULT_CURRENCY } from '../src/money.ts';
import { escapeHtml, renderReportHtml } from '../src/report-html.ts';

const CLI = fileURLToPath(new URL('../src/cli.ts', import.meta.url));

function tempHome(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'budgetflow-html-'));
}

function cli(home: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, BUDGETFLOW_HOME: home },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
}

function report(overrides: Partial<MonthReport> = {}): MonthReport {
  return {
    month: '2026-12',
    incomeMinor: 500_000,
    outflowMinor: 320_000,
    netMinor: 180_000,
    savingsRate: 0.36,
    assignedMinor: 300_000,
    envelopeSpentMinor: 210_000,
    readyToAssignMinor: 45_000,
    overspent: [],
    categories: [
      { name: 'Groceries', assignedMinor: 30_000, spentMinor: 21_000, availableMinor: 9_000 },
      { name: 'Rent', assignedMinor: 120_000, spentMinor: 120_000, availableMinor: 0 },
    ],
    ...overrides,
  };
}

test('escapeHtml handles every dangerous character', () => {
  assert.equal(escapeHtml(`<b>&"'</b>`), '&lt;b&gt;&amp;&quot;&#39;&lt;/b&gt;');
});

test('the report is a standalone HTML document with the month and cards', () => {
  const html = renderReportHtml(report(), DEFAULT_CURRENCY);
  assert.match(html, /^<!doctype html>\n<html lang="en">/);
  assert.match(html, /<title>budgetflow report - 2026-12<\/title>/);
  assert.match(html, /<h1>Monthly report<\/h1>/);
  assert.match(html, /2026-12 &middot; USD/);
  assert.match(html, /Income<\/span><span class="value">\$5,000\.00/);
  assert.match(html, /Savings rate<\/span><span class="value">36\.0%/);
  assert.match(html, /Ready to assign<\/span><span class="value">\$450\.00/);
  assert.doesNotMatch(html, /https?:\/\//); // no external assets
  assert.doesNotMatch(html, /<script/);
});

test('categories become table rows with a usage bar', () => {
  const html = renderReportHtml(report(), DEFAULT_CURRENCY);
  assert.match(html, /<td>Groceries<\/td>/);
  assert.match(html, /<td>Rent<\/td>/);
  // Groceries: spent 21000 of funded 30000 -> 70%
  assert.match(html, /title="70% of funded money spent"><span style="width: 70%">/);
  // Rent: fully spent -> 100%
  assert.match(html, /title="100% of funded money spent"><span style="width: 100%">/);
});

test('overspent categories are highlighted and escaped', () => {
  const html = renderReportHtml(
    report({
      overspent: [{ name: 'Snacks <hot>', assignedMinor: 1_000, spentMinor: 3_500, availableMinor: -2_500 }],
      categories: [{ name: 'Snacks <hot>', assignedMinor: 1_000, spentMinor: 3_500, availableMinor: -2_500 }],
    }),
    DEFAULT_CURRENCY,
  );
  assert.match(html, /Snacks &lt;hot&gt;/);
  assert.match(html, /class="over"><td>Snacks &lt;hot&gt;<\/td>/);
  assert.match(html, /title="100% of funded money spent"><span style="width: 100%">/);
});

test('an empty month says so instead of printing empty tables', () => {
  const html = renderReportHtml(
    report({ categories: [], overspent: [], savingsRate: null }),
    { symbol: 'EUR', code: 'EUR' },
  );
  assert.match(html, /No categories this month\./);
  assert.match(html, /No overspent categories\./);
  assert.match(html, /Savings rate<\/span><span class="value">n\/a</);
  assert.match(html, /EUR/);
});

test('the same report always renders the same HTML', () => {
  assert.equal(renderReportHtml(report(), DEFAULT_CURRENCY), renderReportHtml(report(), DEFAULT_CURRENCY));
});

test('CLI: report --html prints a document', () => {
  const home = tempHome();
  try {
    cli(home, 'categories', 'add', 'Groceries', '--budget', '300');
    cli(home, 'spend', 'Groceries', '42.50');
    const result = cli(home, 'report', '--html');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^<!doctype html>/);
    assert.match(result.stdout, /Groceries/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI: report --html --out writes the file', () => {
  const home = tempHome();
  try {
    cli(home, 'categories', 'add', 'Groceries', '--budget', '300');
    const target = path.join(home, 'report.html');
    const result = cli(home, 'report', '--html', '--out', target);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Wrote HTML report/);
    assert.match(fs.readFileSync(target, 'utf8'), /<!doctype html>/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI: --json and --html cannot be combined, and --out needs --html', () => {
  const home = tempHome();
  try {
    const both = cli(home, 'report', '--json', '--html');
    assert.equal(both.status, 2);
    assert.match(both.stderr, /Choose one of --json or --html/);

    const out = cli(home, 'report', '--json', '--out', 'x.json');
    assert.equal(out.status, 2);
    assert.match(out.stderr, /--out only applies to --html/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('CLI: help documents the HTML report', () => {
  const home = tempHome();
  try {
    assert.match(cli(home, '--help').stdout, /--html/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
