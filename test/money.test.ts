import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MoneyError,
  formatAmountPlain,
  formatMoney,
  formatSignedMoney,
  parseMoney,
} from '../src/money.ts';

const USD = { symbol: '$', code: 'USD' };

test('parseMoney accepts whole and decimal amounts', () => {
  assert.equal(parseMoney('1200'), 120000);
  assert.equal(parseMoney('1200.5'), 120050);
  assert.equal(parseMoney('1200.05'), 120005);
  assert.equal(parseMoney('0.5'), 50);
  assert.equal(parseMoney('.99'), 99);
});

test('parseMoney strips currency symbols, letters and thousands separators', () => {
  assert.equal(parseMoney('$1,200.50'), 120050);
  assert.equal(parseMoney('USD 1 234.56'), 123456);
  assert.equal(parseMoney(' 12.34 '), 1234);
});

test('parseMoney understands bank-style negatives', () => {
  assert.equal(parseMoney('-42.10'), -4210);
  assert.equal(parseMoney('(42.10)'), -4210);
  assert.equal(parseMoney('42.10-'), -4210);
  assert.equal(parseMoney('-$42.10'), -4210);
});

test('parseMoney rejects malformed amounts instead of guessing', () => {
  assert.throws(() => parseMoney(''), MoneyError);
  assert.throws(() => parseMoney('abc'), MoneyError);
  assert.throws(() => parseMoney('1.234'), MoneyError);
  assert.throws(() => parseMoney('1.2.3'), MoneyError);
});

test('parseMoney rejects letters between digits instead of silently dropping them', () => {
  assert.throws(() => parseMoney('1e3'), MoneyError);
  assert.throws(() => parseMoney('1.5e3'), MoneyError);
  // A currency prefix or suffix is still fine.
  assert.equal(parseMoney('USD 12.00'), 1200);
  assert.equal(parseMoney('12.00 USD'), 1200);
});

test('formatMoney groups thousands and keeps the sign', () => {
  assert.equal(formatMoney(120050, USD), '$1,200.50');
  assert.equal(formatMoney(-4210, USD), '-$42.10');
  assert.equal(formatMoney(5, USD), '$0.05');
  assert.equal(formatMoney(0, USD), '$0.00');
});

test('formatMoney respects a custom currency symbol', () => {
  assert.equal(formatMoney(123456, { symbol: '€', code: 'EUR' }), '€1,234.56');
});

test('formatAmountPlain round-trips through parseMoney', () => {
  for (const minor of [0, 5, -4210, 120050, -120050]) {
    assert.equal(parseMoney(formatAmountPlain(minor)), minor);
  }
});

test('formatSignedMoney adds a plus for positives only', () => {
  assert.equal(formatSignedMoney(3456, USD), '+$34.56');
  assert.equal(formatSignedMoney(-3456, USD), '-$34.56');
  assert.equal(formatSignedMoney(0, USD), '$0.00');
});
