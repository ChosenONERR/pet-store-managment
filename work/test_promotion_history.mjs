import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Load the real pure parsers without starting Chrome or touching an account.
const source = readFileSync(new URL('./meituan_promotion_extract.mjs', import.meta.url), 'utf8');
const implementation = source.slice(source.indexOf('function walk('), source.indexOf('async function main('));
const { findHistorySpend, findHomepageTotal } = new Function(implementation + '\nreturn { findHistorySpend, findHomepageTotal };')();
const day = '2026-11-30';
const row = (date, amount, unDebit) => ({ date, reason: '推广消费', amount, unDebit });
const envelope = (flowVoList, count = flowVoList.length) => ({ code: 0, data: { flowVoList, count } });
const zero = { amount: 0, provisional: false, noSpend: true };
const current = (...rows) => findHistorySpend(envelope(rows), day, false);
const recover = (response) => findHistorySpend(response, day, true);
const newer = row('2026-12-01', -1800, false);
const older = row('2026-11-29', -1800, false);
const recharge = { date: day, reason: '充值' };

assert.deepEqual(recover(envelope([])), zero);
assert.deepEqual(recover(envelope([older], 40)), zero); // Latest page reaches an older day.
assert.deepEqual(recover(envelope([newer, recharge, older], 40)), zero);
assert.deepEqual(recover(envelope([newer])), zero); // Entire ledger fits on the page.
assert.throws(() => recover(envelope([newer], 40)), /does not cover/);
assert.throws(() => recover(envelope([newer, recharge], 40)), /does not cover/);
assert.throws(() => recover(envelope([newer, row(day, -1800, false)], 40)), /does not cover/);
assert.throws(() => recover(envelope([older, newer])), /unordered/);
assert.throws(() => recover(envelope([{ ...older, date: null }])), /malformed/);
assert.throws(() => recover(envelope([{ ...older, reason: '' }])), /malformed/);
assert.throws(() => recover({ ...envelope([]), code: 401 }), /did not report success/);
assert.throws(() => recover({ code: 0, data: {} }), /Unexpected/);
assert.throws(() => recover(envelope([], 40)), /Unexpected/);
assert.throws(() => recover(envelope([older], 0)), /Unexpected/);
assert.throws(() => recover(envelope([row(day, null, false)])), /Invalid promotion/);
assert.throws(() => recover(envelope([row(day, '', false)])), /Invalid promotion/);
assert.throws(() => recover(envelope([row(day, 1800, undefined)])), /Invalid promotion/);
assert.throws(() => recover(envelope([row(day, -1800, true), row(day, -1900, false)])), /Expected one/);
assert.deepEqual(recover(envelope([row(day, 0, false)])), { amount: 0, provisional: false });
assert.deepEqual(recover(envelope([row(day, -1800, false)])), { amount: 1800, provisional: false });
assert.equal(recover(envelope([row(day, -1800, true)])).provisional, true);
assert.equal(current(newer), null);
assert.equal(current(row(day, -1800, true), row(day, -1700, false)).amount, 1800);
assert.throws(() => current(row(day, null, false)), /Invalid promotion/);
assert.throws(() => findHomepageTotal({ code: 401, data: { total: 0 } }), /did not report success/);
assert.throws(() => findHomepageTotal({ code: 0, data: { total: null } }));
assert.equal(findHomepageTotal({ code: 0, data: { total: 0 } }), 0);
console.log('Promotion history: 27 offline assertions, no external operations');
