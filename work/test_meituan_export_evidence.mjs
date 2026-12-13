import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { rowFacts, selectDownload, submissionFacts } from './meituan_export_evidence.mjs';

const shop = '34264452';
const oldId = '1000000000000000001', freshId = '1000000000000000002';
function row(id, status = '生成成功') {
  return { id, source: shop, target: shop, status, href: 'private', key: 'same-second',
    time: 100000, operationTime: '2026.12.13 00:04:50' };
}
const before = [row(oldId)];
const after = [row(freshId), ...before];
const submitted = { receipt: submissionFacts({ data: { taskId: freshId, shopId: shop, scope: 'all_products' } }),
  pageProducts: 1084, dialogProducts: 1084 };
const select = (rows, s = submitted) => selectDownload(before, rows, s, 100000);

test('任务编号保留 19 位，拒绝失真的数字和普通 id', () => {
  const record = { id: freshId, source_poi: shop, target_poi: shop };
  const node = { __reactFiber: { return: { memoizedProps: { record } } } };
  assert.equal(rowFacts(node).id, freshId);
  record.id = Number(freshId);
  assert.equal(rowFacts(node).id, null);
  assert.equal(submissionFacts({ data: { taskId: record.id } }), null);
  assert.equal(submissionFacts({ id: freshId }), null);
  assert.equal(submissionFacts(undefined), null);
});

test('同秒旧任务不能冒充新任务，提交、下载指纹一致且不传原始信息', () => {
  assert.equal(select(before), null);
  assert.equal(select([row(freshId, '生成中'), ...before]), null);
  const { task, evidence } = select(after);
  assert.equal(task.id, freshId);
  assert.equal(evidence.task_fingerprint, createHash('sha256')
    .update(['catalog-task-v1', shop, freshId].join('\0')).digest('hex'));
  assert.equal(evidence.submission_fingerprint, evidence.task_fingerprint);
  assert.equal(evidence.scope, 'all_products');
  assert.doesNotMatch(JSON.stringify(evidence), /private|1000000000000000002/);
});

test('无回执不确认来源；两个新任务不按时间任选，已知回执只匹配本次', () => {
  const observe = { ...submitted, receipt: null };
  const { evidence } = select(after, observe);
  assert.equal(evidence.submission_fingerprint, null);
  assert.equal(evidence.scope, 'unknown');
  assert.equal(select(before, observe), null);
  assert.equal(selectDownload([row(null)], before, observe, 100000), null);
  const extra = row('1000000000000000003');
  assert.equal(select([extra, ...before]), null);
  assert.throws(() => select([extra, ...after], observe));
  const result = select([extra, ...after]);
  assert.equal(result.task.id, freshId);
  assert.equal(result.evidence.single_new, false);
  assert.equal(result.evidence.scope, 'unknown');
});

test('明确错店、旧回执、失败或无范围不放行商城', () => {
  assert.throws(() => select([{ ...row(freshId), target: 'other' }]));
  assert.throws(() => select(after, { receipt: { id: oldId } }));
  assert.throws(() => select(after, { receipt: { id: freshId, shop: 'other' } }));
  assert.throws(() => select([row(freshId, '生成失败')]));
  assert.equal(select(after, { receipt: { id: freshId, shop } }).evidence.scope, 'unknown');
  assert.equal(select([{ ...row(freshId), source: null }]).evidence.task_fingerprint, null);
  assert.equal(select([{ ...row(freshId), time: 100 }]), null);
});

test('离线弹窗只提交一次，页面脚本保留范围计数和完整编号', async () => {
  // Only run the two frame adapters; importing the CLI would start a real export.
  const src = readFileSync(new URL('./meituan_inventory_export.mjs', import.meta.url), 'utf8');
  let calls = 0;
  const visible = { offsetParent: {}, getBoundingClientRect: () => ({ width: 10, height: 10 }) };
  const button = { ...visible, innerText: '新增下载文件', __reactProps: {
    onClick: async () => {
      calls++;
      return { data: { taskId: freshId, shopId: shop, scope: 'all_products' } };
    },
  } };
  const record = { id: freshId, source_poi: shop, target_poi: shop };
  const link = { href: 'private' };
  const tr = { innerText: '下载搜索商品', __reactFiber: { memoizedProps: { record } },
    querySelector: () => link,
    querySelectorAll: selector => selector === 'td'
      ? ['下载搜索商品', '2026.12.13 00:04:50', '生成成功'].map(innerText => ({ innerText })) : [link] };
  const modal = { ...visible, innerText: '下载全部共1084个商品 新增下载文件',
    querySelectorAll: selector => selector === 'button' ? [button] : [tr] };
  const root = { body: { innerText: '全部 1084' }, querySelectorAll: () => [modal] };
  const env = vm.createContext({ submissionFacts, rowFacts, setTimeout: () => 0,
    document: { querySelector: () => ({ contentDocument: root }) },
    evaluate: async (_, code) => vm.runInContext(code, env) });
  vm.runInContext(src.slice(src.indexOf('async function invokeReactFrameClick'),
    src.indexOf('async function trustedClickFrameButton')), env);
  vm.runInContext(src.slice(src.indexOf('async function getExportTasks'),
    src.indexOf('function parseMeituanTaskTime')), env);
  const facts = await env.invokeReactFrameClick('offline', 'button', '新增下载文件', true);
  const rows = await env.getExportTasks('offline');
  assert.equal(calls, 1);
  assert.equal(facts.receipt.id, freshId);
  assert.equal(facts.pageProducts, 1084);
  assert.equal(facts.dialogProducts, 1084);
  assert.equal(rows[0].id, freshId);
  assert.equal(rows[0].href, link.href);
});

