/**
 * Money is always an integer number of minor units (cents). Parsing and
 * formatting work on strings so a value like 0.1 + 0.2 can never drift.
 */

export interface Currency {
  symbol: string;
  code: string;
}

export const DEFAULT_CURRENCY: Currency = { symbol: '$', code: 'USD' };

export class MoneyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MoneyError';
  }
}

/**
 * Parse a human amount into integer minor units.
 * Accepts "1200", "1200.5", "$1,200.50", "USD 12", "-42.10", "(42.10)" and
 * "42.10-" (bank style negatives). Comma is a thousands separator; the decimal
 * mark is always a dot. More than two decimal places is an error, never
 * silently rounded.
 */
export function parseMoney(raw: string): number {
  const original = raw;
  let text = raw.trim();
  if (text === '') {
    throw new MoneyError('Amount is empty. Pass a number like 1200 or 12.34.');
  }
  // A letter or symbol wedged between digits ("1e3", "1O0") is a typo or an
  // exponent, not a currency marker - dropping it would silently change the
  // value, so refuse it instead.
  if (/\d[^\d.,()+\-\s]\d/.test(text)) {
    throw new MoneyError(`Cannot parse amount "${original}". Use a number like 1200, 1200.50 or $1,200.50.`);
  }
  // Drop currency symbols and letters ("$", "EUR", "USD"), keep digits and separators.
  text = text.replace(/[^\d.,()+\-]/g, '');
  let negative = false;
  if (text.startsWith('(') && text.endsWith(')')) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.endsWith('-')) {
    negative = true;
    text = text.slice(0, -1);
  }
  if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }
  if (text.startsWith('+')) {
    text = text.slice(1);
  }
  text = text.replace(/,/g, '');
  if (!/^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(text)) {
    throw new MoneyError(
      `Cannot parse amount "${original}". Use a number like 1200, 1200.50, $1,200.50 or (12.34) for a negative.`,
    );
  }
  const [wholePart, fractionPart = ''] = text.split('.');
  const whole = wholePart === '' ? 0 : Number(wholePart);
  const fraction = Number(fractionPart.padEnd(2, '0') || '0');
  const minor = whole * 100 + fraction;
  if (!Number.isSafeInteger(minor)) {
    throw new MoneyError(`Amount "${original}" is too large.`);
  }
  return negative ? -minor : minor;
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatMoney(minor: number, currency: Currency = DEFAULT_CURRENCY): string {
  if (!Number.isInteger(minor)) {
    throw new MoneyError(`Cannot format non-integer minor units: ${minor}.`);
  }
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const major = groupThousands(String(Math.floor(abs / 100)));
  const cents = String(abs % 100).padStart(2, '0');
  return `${sign}${currency.symbol}${major}.${cents}`;
}

export function formatSignedMoney(minor: number, currency: Currency = DEFAULT_CURRENCY): string {
  const sign = minor > 0 ? '+' : '';
  return `${sign}${formatMoney(minor, currency)}`;
}

/** Machine-friendly amount with no symbol or grouping, e.g. "-1234.56". */
export function formatAmountPlain(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
