/**
 * Bank CSV reading: a small RFC 4180 parser (quotes, embedded commas and
 * newlines, CRLF, BOM), header auto-detection with per-column overrides, and
 * the dedupe key used to make repeat imports harmless.
 */

import { parseMoney } from './money.ts';

export class CsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CsvError';
  }
}

export interface CsvTable {
  header: string[];
  rows: string[][];
}

export function parseCsv(text: string): CsvTable {
  const source = text.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && field === '') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (ch === ',') {
      record.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && source[i + 1] === '\n') i += 1;
      i += 1;
      record.push(field);
      field = '';
      records.push(record);
      record = [];
      continue;
    }
    field += ch;
    i += 1;
  }
  if (inQuotes) {
    throw new CsvError('CSV has an unterminated quoted field. Check the file for a missing closing quote.');
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  const cleaned = records
    .map((cells) => cells.map((cell) => cell.trim()))
    .filter((cells) => cells.some((cell) => cell !== ''));
  if (cleaned.length === 0) {
    throw new CsvError('CSV is empty. Pass a bank export that has a header row.');
  }
  const header = cleaned[0].map((cell, index) => (cell === '' ? `column_${index + 1}` : cell));
  return { header, rows: cleaned.slice(1) };
}

export interface ColumnMapping {
  date: string;
  description: string;
  amount?: string;
  debit?: string;
  credit?: string;
}

export interface ColumnOverrides {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
}

function normalizeHeader(header: string): string {
  return header
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function guessColumns(header: string[]): Partial<ColumnMapping> {
  const normalized = header.map(normalizeHeader);
  const pick = (...tests: Array<(value: string) => boolean>): string | undefined => {
    for (const test of tests) {
      const index = normalized.findIndex(test);
      if (index !== -1) return header[index];
    }
    return undefined;
  };
  return {
    date: pick(
      (value) => value === 'date',
      (value) => /\bdate\b/.test(value),
    ),
    description: pick(
      (value) => ['description', 'merchant', 'payee', 'memo', 'narrative', 'name', 'details'].includes(value),
      (value) => /(description|merchant|payee|memo|narrative)/.test(value),
    ),
    amount: pick(
      (value) => ['amount', 'amt', 'value'].includes(value),
      (value) => /\bamount\b/.test(value) && !/(debit|credit|withdraw|deposit)/.test(value),
    ),
    debit: pick(
      (value) => ['debit', 'withdrawal', 'withdrawals', 'money out', 'outflow'].includes(value),
      (value) => /debit|withdraw/.test(value),
    ),
    credit: pick(
      (value) => ['credit', 'deposit', 'deposits', 'money in', 'inflow'].includes(value),
      (value) => /credit|deposit/.test(value),
    ),
  };
}

export function resolveMapping(header: string[], overrides: ColumnOverrides = {}): ColumnMapping {
  const guessed = guessColumns(header);
  const date = overrides.date ?? guessed.date;
  const description = overrides.description ?? guessed.description;
  const amountOverride = overrides.amount;
  const wantsDebitCredit = overrides.debit !== undefined || overrides.credit !== undefined;
  const amount = amountOverride ?? (wantsDebitCredit ? undefined : guessed.amount);
  const debit = overrides.debit ?? (amount ? undefined : guessed.debit);
  const credit = overrides.credit ?? (amount ? undefined : guessed.credit);
  const missing: string[] = [];
  if (!date) missing.push('date column (--date-col)');
  if (!description) missing.push('description column (--desc-col)');
  if (!amount && !(debit && credit)) {
    missing.push('amount column (--amount-col) or debit + credit columns (--debit-col, --credit-col)');
  }
  if (missing.length > 0) {
    throw new CsvError(
      `Could not detect ${missing.join(', ')}. Headers found: ${header.join(', ')}. Pass the column names explicitly, e.g. --date-col "Transaction Date".`,
    );
  }
  const mapping: ColumnMapping = { date: date as string, description: description as string };
  if (amount) {
    mapping.amount = amount;
  } else {
    mapping.debit = debit as string;
    mapping.credit = credit as string;
  }
  return mapping;
}

function buildIsoDate(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null;
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > daysInMonth) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Dates understood: YYYY-MM-DD, YYYY/MM/DD and US-style MM/DD/YYYY or
 * MM-DD-YYYY. Slashed short dates are read month-first unless `dayFirst` is
 * set, in which case DD/MM/YYYY (or DD-MM-YYYY) is assumed.
 */
export function parseCsvDate(raw: string, dayFirst = false): string | null {
  const text = raw.trim();
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (match) return buildIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(text);
  if (match) return buildIsoDate(Number(match[1]), Number(match[2]), Number(match[3]));
  match = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  if (match) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    return dayFirst ? buildIsoDate(Number(match[3]), second, first) : buildIsoDate(Number(match[3]), first, second);
  }
  return null;
}

export interface BankRow {
  date: string;
  description: string;
  amountMinor: number;
  line: number;
}

export interface ParsedBankRows {
  rows: BankRow[];
  skipped: number;
}

export interface ParseBankOptions {
  /** Read slashed dates as DD/MM/YYYY instead of MM/DD/YYYY. */
  dayFirst?: boolean;
}

export function parseBankRows(table: CsvTable, mapping: ColumnMapping, options: ParseBankOptions = {}): ParsedBankRows {
  const columnIndex = (name: string, kind: string): number => {
    const index = table.header.findIndex((cell) => cell === name);
    if (index === -1) {
      throw new CsvError(`Column "${name}" (${kind}) is not in the CSV header: ${table.header.join(', ')}.`);
    }
    return index;
  };
  const dateIndex = columnIndex(mapping.date, 'date');
  const descriptionIndex = columnIndex(mapping.description, 'description');
  const amountIndex = mapping.amount ? columnIndex(mapping.amount, 'amount') : -1;
  const debitIndex = mapping.debit ? columnIndex(mapping.debit, 'debit') : -1;
  const creditIndex = mapping.credit ? columnIndex(mapping.credit, 'credit') : -1;
  const rows: BankRow[] = [];
  let skipped = 0;
  table.rows.forEach((cells, index) => {
    const line = index + 2;
    const rawDate = (cells[dateIndex] ?? '').trim();
    const description = (cells[descriptionIndex] ?? '').trim();
    let amountMinor: number;
    if (amountIndex !== -1) {
      const rawAmount = (cells[amountIndex] ?? '').trim();
      if (rawAmount === '') {
        if (rawDate === '') return;
        skipped += 1;
        return;
      }
      if (rawDate === '') {
        throw new CsvError(`Row ${line}: missing date. Expected a date in column "${mapping.date}".`);
      }
      amountMinor = parseRowMoney(rawAmount, line, 'amount');
    } else {
      const rawDebit = (cells[debitIndex] ?? '').trim();
      const rawCredit = (cells[creditIndex] ?? '').trim();
      if (rawDebit === '' && rawCredit === '') {
        if (rawDate === '') return;
        skipped += 1;
        return;
      }
      if (rawDate === '') {
        throw new CsvError(`Row ${line}: missing date. Expected a date in column "${mapping.date}".`);
      }
      const debit = rawDebit === '' ? 0 : Math.abs(parseRowMoney(rawDebit, line, 'debit'));
      const credit = rawCredit === '' ? 0 : Math.abs(parseRowMoney(rawCredit, line, 'credit'));
      amountMinor = credit - debit;
    }
    const date = parseCsvDate(rawDate, options.dayFirst ?? false);
    if (!date) {
      throw new CsvError(
        `Row ${line}: cannot parse date "${rawDate}". Supported: YYYY-MM-DD, YYYY/MM/DD, MM/DD/YYYY${options.dayFirst ? ', DD/MM/YYYY' : ''}.`,
      );
    }
    rows.push({ date, description: description || '(no description)', amountMinor, line });
  });
  return { rows, skipped };
}

function parseRowMoney(raw: string, line: number, column: string): number {
  try {
    return parseMoney(raw);
  } catch {
    throw new CsvError(`Row ${line}: cannot parse ${column} "${raw}". Use a number like 84.23.`);
  }
}

export function normalizeDescription(text: string): string {
  return text.toLowerCase().normalize('NFKC').replace(/\s+/g, ' ').trim();
}

export function dedupeKey(date: string, amountMinor: number, description: string): string {
  return `${date}|${amountMinor}|${normalizeDescription(description)}`;
}
