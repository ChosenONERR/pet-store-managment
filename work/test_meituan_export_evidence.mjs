import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import vm from 'node:vm';
import test from 'node:test';
import { nightExport, nightSubmissionExpression, rowFacts, selectDownload, submissionFacts } from './meituan_export_evidence.mjs';

const shop = '34264452';
const oldId = '1000000000000000001', freshId = '1000000000000000002';
function row(id, status = '生成成功') {
  return { id, source: shop, target: shop, status, href: 'private', key: 'same-second',
    time: 100000, operationTime: '2026.12.13 00:04:50' };
}
const before = [row(oldId)];
const after = [row(freshId), ...before];

test('折叠历史仅展开标题，等待非空且连续稳定；不操作其他按钮，空历史拒绝提交', async () => {
  const src = readFileSync(new URL('./meituan_inventory_export.mjs', import.meta.url),'utf8');
  let clicks=0, collapsed=true;
  const title={innerText:'下载任务列表', closest:()=>null,
    querySelector:s=>s==='.roo-icon-chevron-down-new' && collapsed,
    click(){clicks++; collapsed=false;}};
  const modal={querySelector:s=>s.includes('Download-history_title') ? title : null};
  const samples=[[],before,after,after];
  const env=vm.createContext({modal, sleep:async()=>{},exportModalExpression:x=>x,
    evaluate:async(_,x)=>vm.runInContext(x,env),getExportTasks:async()=>samples.shift()||[]});
  vm.runInContext(src.slice(src.indexOf('async function expandHistory'),src.indexOf('async function clickCreateExport')),env);
  assert.equal(await env.snapshotHistory('offline'),after);
  assert.equal(clicks,1);
  collapsed=true;
  title.innerText='新增下载文件';
  await assert.rejects(env.snapshotHistory('offline'),/未提交导出/);
  assert.equal(clicks,1);
});
const submitted = { receipt: submissionFacts({ data: { taskId: freshId, shopId: shop, scope: 'all_products' } }),
  pageProducts: 1084, dialogProducts: 1084 };
const select = (rows, s = submitted) => selectDownload(before, rows, s, 100000);

// Execute the serialized frame code against fake transports only. Never import the exporter CLI.
async function nightClick({ fetch = false, store = shop, result = { taskId: freshId }, status = 200,
    duplicate = false, fail = false, wrongCount = false, fields = ['sku_id', 'stock'],
    response = JSON.stringify({ data: result }) } = {}) {
  const url = 'https://shangoue.meituan.com/example';
  const post = JSON.stringify({ wmPoiId: store, downloadFields: fields, searchWord: 'private' });
  let clicks = 0, requests = 0;
  class XHR {
    open() {}
    addEventListener(_, callback) { this.callback = callback; }
    send() { requests++; this.status = status; this.response = response; this.callback?.(); }
  }
  const frame = { location: { href: url }, XMLHttpRequest: XHR,
    async fetch() { requests++; return { status, clone: () => ({ text: async () => response }) }; } };
  const original = [XHR.prototype.open, XHR.prototype.send, frame.fetch];
  const button = { innerText: '新增下载文件', offsetParent: {}, click() {
    clicks++;
    if (fail) throw Error('lost');
    for (let i = 0; i < (duplicate ? 2 : 1); i++) {
      if (fetch) frame.fetch(url, { method: 'POST', body: post });
      else {
        const xhr = new XHR();
        xhr.open('POST', url);
        xhr.send(post);
      }
    }
  } };
  const modal = { innerText: '下载全部共1084个商品 新增下载文件', offsetParent: {},
    getBoundingClientRect: () => ({ width: 1, height: 1 }),
    querySelectorAll: k => k === 'button' ? [button] : [{ value: 'stock' }, { value: 'sku_id' }] };
  const root = { defaultView: frame, body: { innerText: wrongCount ? '全部 1085' : '全部 1084' },
    querySelectorAll: () => [modal] };
  const src = readFileSync(new URL('./meituan_inventory_export.mjs', import.meta.url), 'utf8');
  const env = vm.createContext({ URL, URLSearchParams, setTimeout: setImmediate,
    document: { querySelector: () => ({ contentDocument: root }) } });
  vm.runInContext(src.slice(src.indexOf('function exportModalExpression'), src.indexOf('async function captureDiagnostics')), env);
  try {
    const expression = env.exportModalExpression(nightSubmissionExpression(['sku_id', 'stock']));
    const result = await vm.runInContext(expression, env);
    assert.doesNotMatch(JSON.stringify(result), /private|https:/);
    return result;
  } finally {
    assert.deepEqual([XHR.prototype.open, XHR.prototype.send, frame.fetch], original);
    assert.equal(clicks, wrongCount ? 0 : 1);
    assert.equal(requests, wrongCount || fail ? 0 : duplicate ? 2 : 1);
  }
}

test('夜间 XHR 和 fetch 回执绑定本店、保留长编号，不把内容一致当全店范围', async () => {
  for (const fetch of [true, false]) {
    const facts = await nightClick({ fetch });
    assert.equal(facts.receipt.id, freshId);
    const { evidence } = select(after, facts);
    assert.equal(evidence.submission_fingerprint, evidence.task_fingerprint);
    assert.equal(evidence.scope, 'unknown');
    const bare = await nightClick({ fetch, response: '{"data":{"taskId":' + freshId + '}}' });
    assert.equal(bare.receipt.id, freshId);
    const scoped = await nightClick({ fetch, result: { taskId: freshId, wmPoiId: shop, scope: 'all_products' } });
    assert.equal(select(after, scoped).evidence.scope, 'all_products');
    assert.doesNotMatch(JSON.stringify(evidence), /private|1000000000000000002/);
  }
});

test('夜间不补点：前置计数变化、错店、并发、点击异常及回执缺失', async () => {
  for (const opts of [{ wrongCount: true }, { store: 'other' }, { duplicate: true },
                      { result: { taskId: freshId, wmPoiId: 'other', scope: 'all_products' } }])
    assert.equal(await nightClick(opts), null);
  await assert.rejects(nightClick({ fail: true }), /lost/);
  for (const opts of [{ response: { data: { taskId: Number(freshId) } } }, { result: { id: freshId } },
                      { status: 500 }, { fields: ['other'] }]) {
    assert.equal(select(after, await nightClick(opts)).evidence.submission_fingerprint, null);
  }
});

test('跨进程同日仅一个提交名额；未知结果不重提；只能取回原任务', () => {
  const state = mkdtempSync(join(tmpdir(), 'petstar-night-'));
  const first = nightExport(state, '2026-12-12'), retry = nightExport(state, '2026-12-12');
  assert.equal(first.reserve(), true);
  assert.equal(retry.reserve(), false);
  assert.throws(() => retry.resume(after));
  first.remember(select(after).evidence);
  assert.throws(() => first.remember(select(after).evidence));
  assert.equal(retry.resume(after).task.id, freshId);
  for (const bad of [before, [...after, row(freshId)], [{ ...after[0], source: 'other' }],
                     [{ ...after[0], operationTime: 'later' }], [row(freshId, '生成中')]])
    assert.throws(() => retry.resume(bad));
  assert.equal(nightExport(state, '2026-12-13').reserve(), true);
  assert.throws(() => nightExport(state, '../day'));
  for (const path of readdirSync(state))
    assert.doesNotMatch(readFileSync(join(state, path), 'utf8'), /private|1000000000000000002/);
});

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

test('打开下载历史时 scope 是 Document，不读弹窗计数，也不提交新任务', async () => {
  const src = readFileSync(new URL('./meituan_inventory_export.mjs', import.meta.url), 'utf8');
  let opens = 0;
  const link = { innerText:'下载全部商品', offsetParent:{}, getBoundingClientRect:() => ({ width:80, height:20 }),
    __reactProps: { onClick:() => { opens++; } } };
  const root = { body:{ innerText:'全部 1085' }, querySelectorAll:selector => selector === 'a' ? [link] : [] };
  const env = vm.createContext({ submissionFacts, document:{ querySelector:() => ({ contentDocument:root }) },
    evaluate:async (_, code) => vm.runInContext(code, env) });
  vm.runInContext(src.slice(src.indexOf('async function invokeReactFrameClick'),
    src.indexOf('async function trustedClickFrameButton')), env);
  const facts = await env.invokeReactFrameClick('offline', 'a', '下载全部商品');
  assert.equal(opens, 1);
  assert.equal(facts.dialogProducts, null);
  assert.equal(facts.receipt, null);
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

