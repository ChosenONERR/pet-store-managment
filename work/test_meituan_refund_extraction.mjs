import assert from 'node:assert/strict';
import { classifyRefundGroup } from './meituan_order_extract.mjs';
import { verifyRefundFinanceRows } from './meituan_refund_finance.mjs';

const cases = [
  { title: '申请退货退款', expected: 'pending' },
  { title: '退款处理中', expected: 'pending' },
  { title: '商家已同意退货退款', expected: 'pending' },
  { title: '系统自动通过退款', expected: 'pending' },
  { title: '商家通过退货申请', expected: 'pending' },
  { title: '商家已收货', expected: 'pending' },
  { title: '顾客取消退货申请', expected: 'closed' },
  { title: '退货退款成功', expected: 'completed' },
  { title: '退款已完成', expected: 'completed' },
  { title: '退款已关闭', expected: 'closed' },
  { title: '商家驳回退款', expected: 'closed' },
  { title: '退款未完成', expected: 'unknown' },
  { title: '售后状态发生变化', expected: 'unknown' },
];

for (const item of cases) {
  const actual = classifyRefundGroup([{ recordId: 'r1', title: item.title }]);
  assert.equal(actual.state, item.expected, `${item.title} should be ${item.expected}`);
  assert.ok(actual.statusTexts.includes(item.title), `${item.title} should remain available as evidence`);
}

const grouped = classifyRefundGroup([
  { recordId: 'r2', title: '申请部分退款' },
  { recordId: 'r2', title: '退款成功' },
]);
assert.equal(grouped.state, 'completed', 'a later completion record must override the earlier request state');

const explicit = classifyRefundGroup([{ recordId: 'r3', statusText: '售后状态', isCompleted: true }]);
assert.equal(explicit.state, 'completed', 'an explicit completion flag must be supported');

const timeline = classifyRefundGroup([
  { title: '顾客申请全部退货', reason: '退款成功' },
  { title: '商家通过退货申请' },
  { title: '商家已收货', desc: '该笔退款会自动退给顾客，退货退款已完成' },
]);
assert.equal(timeline.state, 'completed');
assert.equal(timeline.completionIndex, 2);
assert.equal(timeline.returnState, 'received');
assert.equal(classifyRefundGroup([{ title: '申请退货退款', reason: '退款成功' }]).state, 'pending');
assert.equal(classifyRefundGroup([{ title: '退款成功' }, { title: '顾客取消退货申请' }]).state, 'unknown');
assert.equal(classifyRefundGroup([{ title: '仅退款成功' }]).returnState, 'no_return');
const rows = [
  ['闪购订单', '2026-04-01 19:26:02#4', '配送费', '¥97.91', '未结算'],
  ['订单退款', '2026-04-02 14:56:25', '配送费', '-¥97.91', '未结算'],
];
assert.equal(verifyRefundFinanceRows(rows,'2026-04-01',4).merchantReversal, 97.91);
assert.equal(verifyRefundFinanceRows(rows,'2026-04-01',5), null);
assert.equal(verifyRefundFinanceRows([...rows, rows[1]],'2026-04-01',4), null);
assert.equal(verifyRefundFinanceRows([rows[0], [...rows[1].slice(0,2), '退货运费', ...rows[1].slice(3)]],'2026-04-01',4), null);
process.stdout.write(JSON.stringify({ ok: true, tested_cases: cases.length + 12 }));
