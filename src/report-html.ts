/**
 * Standalone HTML report: one self-contained file with inline CSS, no assets
 * and no scripts, so it can be opened offline, emailed or printed to PDF.
 */

import type { MonthReport } from './budget.ts';
import type { Currency } from './money.ts';
import { formatMoney } from './money.ts';

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] as string,
  );
}

function percent(value: number, total: number): number {
  if (total <= 0) return value > 0 ? 100 : 0;
  return Math.min(100, Math.round((value / total) * 100));
}

function card(label: string, value: string, tone: '' | 'good' | 'bad' = ''): string {
  const className = tone === '' ? 'card' : `card ${tone}`;
  return `      <div class="${className}"><span class="label">${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`;
}

const STYLE = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
body { margin: 0; background: #f4f5f7; color: #1f2933;
  font: 15px/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 860px; margin: 0 auto; padding: 32px 20px 48px; }
header { margin-bottom: 24px; }
.brand { margin: 0; font-size: 12px; letter-spacing: .14em; text-transform: uppercase; color: #7b8794; }
h1 { margin: 4px 0 0; font-size: 28px; }
.month { margin: 2px 0 0; color: #52606d; font-variant-numeric: tabular-nums; }
h2 { margin: 32px 0 10px; font-size: 17px; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.card { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px;
  background: #fff; border: 1px solid #e1e5ea; border-radius: 10px; }
.card .label { font-size: 12px; color: #7b8794; text-transform: uppercase; letter-spacing: .06em; }
.card .value { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
.card.good .value { color: #0f7b4f; }
.card.bad .value { color: #b42318; }
table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e1e5ea; border-radius: 10px; overflow: hidden; }
th, td { padding: 9px 12px; text-align: right; border-top: 1px solid #eef1f4; font-variant-numeric: tabular-nums; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: .05em; color: #7b8794; border-top: 0; background: #fafbfc; }
th:first-child, td:first-child { text-align: left; }
td.num { white-space: nowrap; }
tr.over td { background: #fff4f2; }
.bar { position: relative; width: 130px; height: 8px; background: #e8ebee; border-radius: 99px; overflow: hidden; }
.bar > span { display: block; height: 100%; border-radius: 99px; background: #2f6fed; }
tr.over .bar > span { background: #d92d20; }
.empty { padding: 14px; background: #fff; border: 1px dashed #d5dae0; border-radius: 10px; color: #52606d; }
footer { margin-top: 36px; font-size: 12px; color: #7b8794; }
@media print { body { background: #fff; } main { padding: 0; } .card, table { break-inside: avoid; } }
`;

export function renderReportHtml(report: MonthReport, currency: Currency): string {
  const money = (minor: number): string => escapeHtml(formatMoney(minor, currency));
  const savings = report.savingsRate === null ? 'n/a' : `${(report.savingsRate * 100).toFixed(1)}%`;

  const cards = [
    card('Income', formatMoney(report.incomeMinor, currency)),
    card('Outflows', formatMoney(report.outflowMinor, currency)),
    card('Net', formatMoney(report.netMinor, currency), report.netMinor >= 0 ? 'good' : 'bad'),
    card('Savings rate', savings),
    card('Assigned', formatMoney(report.assignedMinor, currency)),
    card('Envelope spent', formatMoney(report.envelopeSpentMinor, currency)),
    card('Ready to assign', formatMoney(report.readyToAssignMinor, currency), report.readyToAssignMinor >= 0 ? 'good' : 'bad'),
  ].join('\n');

  const rows = report.categories
    .map((row) => {
      const funded = row.availableMinor + row.spentMinor;
      const width = percent(row.spentMinor, funded);
      const over = row.availableMinor < 0;
      return `        <tr${over ? ' class="over"' : ''}>
          <td>${escapeHtml(row.name)}</td>
          <td class="num">${money(row.assignedMinor)}</td>
          <td class="num">${money(row.spentMinor)}</td>
          <td class="num">${money(row.availableMinor)}</td>
          <td><div class="bar" title="${width}% of funded money spent"><span style="width: ${width}%"></span></div></td>
        </tr>`;
    })
    .join('\n');

  const table =
    report.categories.length === 0
      ? '      <p class="empty">No categories this month.</p>'
      : `      <table>
        <thead>
          <tr><th>Category</th><th>Assigned</th><th>Spent</th><th>Available</th><th>Used</th></tr>
        </thead>
        <tbody>
${rows}
        </tbody>
      </table>`;

  const overspent =
    report.overspent.length === 0
      ? '      <p class="empty">No overspent categories.</p>'
      : `      <table>
        <thead><tr><th>Category</th><th>Available</th></tr></thead>
        <tbody>
${report.overspent
  .map((row) => `          <tr class="over"><td>${escapeHtml(row.name)}</td><td class="num">${money(row.availableMinor)}</td></tr>`)
  .join('\n')}
        </tbody>
      </table>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>budgetflow report - ${escapeHtml(report.month)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
  <header>
    <p class="brand">budgetflow</p>
    <h1>Monthly report</h1>
    <p class="month">${escapeHtml(report.month)} &middot; ${escapeHtml(currency.code)}</p>
  </header>

  <section class="cards">
${cards}
  </section>

  <h2>Envelopes</h2>
${table}

  <h2>Overspent</h2>
${overspent}

  <footer>Generated by budgetflow from your local ledger. Amounts in ${escapeHtml(currency.code)} (${escapeHtml(currency.symbol)}).</footer>
</main>
</body>
</html>
`;
}
