import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CsvError,
  dedupeKey,
  normalizeDescription,
  parseBankRows,
  parseCsv,
  parseCsvDate,
  resolveMapping,
} from '../src/csv.ts';

test('parseCsv handles quoted fields, embedded commas and escaped quotes', () => {
  const table = parseCsv('Date,Merchant,Amount\n2026-11-05,"SHOP, INC.","-1,234.00"\n2026-11-06,"He said ""hi""",-10.00\n');
  assert.deepEqual(table.header, ['Date', 'Merchant', 'Amount']);
  assert.deepEqual(table.rows[0], ['2026-11-05', 'SHOP, INC.', '-1,234.00']);
  assert.deepEqual(table.rows[1], ['2026-11-06', 'He said "hi"', '-10.00']);
});

test('parseCsv handles CRLF, a BOM and a trailing newline', () => {
  const table = parseCsv('\uFEFFDate,Description,Amount\r\n2026-11-01,Paycheck,2500.00\r\n');
  assert.deepEqual(table.header, ['Date', 'Description', 'Amount']);
  assert.equal(table.rows.length, 1);
  assert.equal(table.rows[0][1], 'Paycheck');
});

test('parseCsv keeps newlines inside quoted fields', () => {
  const table = parseCsv('A,B\n"line one\nline two",2\n');
  assert.deepEqual(table.rows[0], ['line one\nline two', '2']);
});

test('parseCsv rejects an unterminated quote', () => {
  assert.throws(() => parseCsv('A,B\n"oops,2\n'), CsvError);
});

test('parseCsv rejects an empty file', () => {
  assert.throws(() => parseCsv(''), CsvError);
});

test('resolveMapping detects common bank headers', () => {
  const mapping = resolveMapping(['Transaction Date', 'Payee', 'Debit', 'Credit']);
  assert.equal(mapping.date, 'Transaction Date');
  assert.equal(mapping.description, 'Payee');
  assert.equal(mapping.debit, 'Debit');
  assert.equal(mapping.credit, 'Credit');
});

test('resolveMapping prefers an amount column over debit/credit', () => {
  const mapping = resolveMapping(['Date', 'Description', 'Amount']);
  assert.equal(mapping.amount, 'Amount');
  assert.equal(mapping.debit, undefined);
  assert.equal(mapping.credit, undefined);
});

test('resolveMapping honours explicit overrides', () => {
  const mapping = resolveMapping(['When', 'Who', 'How much'], {
    date: 'When',
    description: 'Who',
    amount: 'How much',
  });
  assert.deepEqual(mapping, { date: 'When', description: 'Who', amount: 'How much' });
});

test('resolveMapping explains what is missing', () => {
  assert.throws(() => resolveMapping(['X', 'Y']), /Could not detect/);
});

test('parseCsvDate reads ISO, slashed and dashed dates', () => {
  assert.equal(parseCsvDate('2026-11-02'), '2026-11-02');
  assert.equal(parseCsvDate('2026/11/2'), '2026-11-02');
  assert.equal(parseCsvDate('11/02/2026'), '2026-11-02');
  assert.equal(parseCsvDate('11-02-2026'), '2026-11-02');
  assert.equal(parseCsvDate('02/30/2026'), null);
  assert.equal(parseCsvDate('not a date'), null);
});

test('parseCsvDate can read slashed dates day-first', () => {
  assert.equal(parseCsvDate('03/04/2026'), '2026-03-04');
  assert.equal(parseCsvDate('03/04/2026', true), '2026-04-03');
  assert.equal(parseCsvDate('25/12/2026'), null);
  assert.equal(parseCsvDate('25/12/2026', true), '2026-12-25');
});

test('parseBankRows turns an amount column into signed minor units', () => {
  const table = parseCsv('Date,Description,Amount\n2026-11-01,Paycheck,"$2,500.00"\n2026-11-02,Shop,(84.23)\n');
  const parsed = parseBankRows(table, { date: 'Date', description: 'Description', amount: 'Amount' });
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0].amountMinor, 250000);
  assert.equal(parsed.rows[1].amountMinor, -8423);
  assert.equal(parsed.skipped, 0);
});

test('parseBankRows turns debit/credit columns into one signed amount', () => {
  const table = parseCsv('Date,Payee,Debit,Credit\n2026-11-01,Pay,,2500.00\n2026-11-02,Shop,84.23,\n');
  const parsed = parseBankRows(table, { date: 'Date', description: 'Payee', debit: 'Debit', credit: 'Credit' });
  assert.equal(parsed.rows[0].amountMinor, 250000);
  assert.equal(parsed.rows[1].amountMinor, -8423);
});

test('parseBankRows skips rows without an amount and reports the count', () => {
  const table = parseCsv('Date,Description,Amount\n2026-11-01,Pending,\n2026-11-02,Pay,-5.00\n');
  const parsed = parseBankRows(table, { date: 'Date', description: 'Description', amount: 'Amount' });
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.skipped, 1);
});

test('parseBankRows reports the line of a bad date', () => {
  const table = parseCsv('Date,Description,Amount\nnot-a-date,Pay,-5.00\n');
  assert.throws(
    () => parseBankRows(table, { date: 'Date', description: 'Description', amount: 'Amount' }),
    /Row 2/,
  );
});

test('dedupeKey normalizes case and whitespace', () => {
  assert.equal(
    dedupeKey('2026-11-01', -500, '  Coffee   SHOP '),
    dedupeKey('2026-11-01', -500, 'coffee shop'),
  );
  assert.notEqual(dedupeKey('2026-11-01', -500, 'Coffee Shop'), dedupeKey('2026-11-02', -500, 'Coffee Shop'));
  assert.notEqual(dedupeKey('2026-11-01', -500, 'Coffee Shop'), dedupeKey('2026-11-01', -501, 'Coffee Shop'));
  assert.equal(normalizeDescription('A  B'), 'a b');
});
