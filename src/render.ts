/**
 * Plain-text rendering: the envelope table with ASCII usage bars and the
 * month report. No colors, no emoji - output stays pipe-friendly.
 */

import type { EnvelopeRow, MonthReport } from './budget.ts';
import type { Currency } from './money.ts';
import { formatMoney } from './money.ts';

function padStart(value: string, width: number): string {
  return value.length >= width ? value : ' '.repeat(width - value.length) + value;
}

function padEnd(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length);
}

/**
 * A 10-cell bar showing how much of a funded envelope has been spent.
 * Overspent envelopes (spent more than funded) are all "!".
 */
export function usageBar(fundedMinor: number, spentMinor: number, width = 10): string {
  if (fundedMinor <= 0) {
    if (spentMinor > 0) return `[${'!'.repeat(width)}]`;
    return `[${'-'.repeat(width)}]`;
  }
  const ratio = Math.min(1, Math.max(0, spentMinor / fundedMinor));
  const filled = Math.round(ratio * width);
  return `[${'#'.repeat(filled)}${'-'.repeat(width - filled)}]`;
}

export function renderEnvelopeTable(
  rows: EnvelopeRow[],
  month: string,
  currency: Currency,
  readyToAssignMinor: number,
): string {
  if (rows.length === 0) {
    return [
      `No categories yet for ${month}.`,
      'Add one with: budgetflow categories add "Groceries" --budget 300',
    ].join('\n');
  }
  const headers = ['Category', 'Assigned', 'Spent', 'Available', 'Used'];
  const cells = rows.map((row) => {
    const funded = row.assignedMinor + row.carryoverMinor;
    return [
      row.category.name,
      formatMoney(row.assignedMinor, currency),
      formatMoney(row.spentMinor, currency),
      formatMoney(row.availableMinor, currency),
      usageBar(funded, row.spentMinor),
    ];
  });
  const widths = headers.map((header, index) =>
    Math.max(header.length, ...cells.map((row) => row[index].length)),
  );
  const lines = [`Envelopes for ${month}`, ''];
  lines.push(headers.map((header, index) => (index === 0 ? padEnd(header, widths[index]) : padStart(header, widths[index]))).join('  '));
  for (const row of cells) {
    lines.push(row.map((cell, index) => (index === 0 ? padEnd(cell, widths[index]) : padStart(cell, widths[index]))).join('  '));
  }
  lines.push('');
  lines.push(`Ready to assign: ${formatMoney(readyToAssignMinor, currency)}`);
  return lines.join('\n');
}

export function renderReport(report: MonthReport, currency: Currency): string {
  const lines: string[] = [];
  lines.push(`Report for ${report.month}`);
  lines.push('');
  lines.push('Cash flow (imported bank activity)');
  lines.push(`  Income        ${padStart(formatMoney(report.incomeMinor, currency), 14)}`);
  lines.push(`  Outflows      ${padStart(formatMoney(report.outflowMinor, currency), 14)}`);
  lines.push(`  Net           ${padStart(formatMoney(report.netMinor, currency), 14)}`);
  lines.push(
    `  Savings rate  ${report.savingsRate === null ? 'n/a (no income)' : `${(report.savingsRate * 100).toFixed(1)}%`}`,
  );
  lines.push('');
  lines.push('Envelopes');
  lines.push(`  Assigned      ${padStart(formatMoney(report.assignedMinor, currency), 14)}`);
  lines.push(`  Spent         ${padStart(formatMoney(report.envelopeSpentMinor, currency), 14)}`);
  lines.push(`  Ready to assign ${formatMoney(report.readyToAssignMinor, currency)}`);
  lines.push('');
  if (report.overspent.length === 0) {
    lines.push('No overspent categories.');
  } else {
    lines.push('Overspent categories');
    for (const row of report.overspent) {
      lines.push(`  ${row.name}  ${formatMoney(row.availableMinor, currency)}`);
    }
  }
  return lines.join('\n');
}
