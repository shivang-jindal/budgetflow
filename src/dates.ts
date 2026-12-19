/**
 * Date helpers. Calendar dates are plain "YYYY-MM-DD" strings so they behave
 * the same in every timezone; "today" is taken from an injected Date so tests
 * can use a fake clock.
 */

const DAY_MS = 86_400_000;

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function todayIso(now: Date): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function monthOf(isoDate: string): string {
  return isoDate.slice(0, 7);
}

export function currentMonth(now: Date): string {
  return monthOf(todayIso(now));
}

export function isValidMonth(month: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
}

export function addMonths(month: string, delta: number): string {
  const [yearText, monthText] = month.split('-');
  const total = Number(yearText) * 12 + (Number(monthText) - 1) + delta;
  const year = Math.floor(total / 12);
  const index = ((total % 12) + 12) % 12;
  return `${year}-${pad2(index + 1)}`;
}

export function addDays(isoDate: string, delta: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

export function daysBetween(fromIso: string, toIso: string): number {
  const from = isoToUtc(fromIso);
  const to = isoToUtc(toIso);
  return Math.round((to - from) / DAY_MS);
}

function isoToUtc(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}
