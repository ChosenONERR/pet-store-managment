import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const shop = '34264452';

// Serialized into the owned product frame. Observe only the one UI submission;
// neither the original request nor its response may leave the page.
export async function submitNight(root, modal, expectedShop, required) {
  const frame = root.defaultView;
  const buttons = [...modal.querySelectorAll('button')].filter(b =>
    b.offsetParent && !b.disabled && b.innerText.trim() === '新增下载文件');
  const selected = [...modal.querySelectorAll('input[type="checkbox"]:checked')].map(i => i.value);
  if (buttons.length !== 1 || !required.every(k => selected.includes(k))) return null;
  const pageProducts = Number(root.body.innerText.match(/全部\s+(\d+)/)?.[1]) || null;
  const dialogProducts = Number(modal.innerText.match(/下载全部共\s*(\d+)\s*个商品/)?.[1]) || null;
  if (pageProducts && dialogProducts && pageProducts !== dialogProducts) return null;

  const requests = new WeakMap();
  const observed = [];
  const proto = frame.XMLHttpRequest.prototype;
  const { open, send } = proto;
  const originalFetch = frame.fetch;
  const decode = value => typeof value === 'string' ? JSON.parse(value) : value;

  function observe(method, url, body) {
    try {
      if (String(method).toUpperCase() !== 'POST') return;
      const target = new URL(url, frame.location.href);
      if (target.protocol !== 'https:' || !target.hostname.endsWith('.meituan.com')) return;
      if (typeof body === 'string' && !body.includes('downloadFields')) return;
      if (typeof body !== 'string' && !(body instanceof frame.FormData) && !(body instanceof frame.URLSearchParams)) return;
      const payload = typeof body === 'string'
        ? (body.trimStart().startsWith('{') ? JSON.parse(body) : Object.fromEntries(new URLSearchParams(body)))
        : Object.fromEntries(body);
      const fields = decode(payload.downloadFields);
      if (!Array.isArray(fields) || !required.every(k => fields.includes(k))) return;
      const record = { shop: String(payload.wmPoiId ?? ''), receipt: null };
      observed.push(record);
      return (status, value) => {
        if (status !== 200 || record.shop !== expectedShop) return;
        try {
          // A bare 19-digit JSON number must come from its exact source token,
          // never from a rounded JS Number (including a pre-decoded XHR object).
          const response = typeof value === 'string' ? JSON.parse(value, (key, item, context) =>
            key === 'taskId' && typeof item === 'number' ? context?.source : item) : value;
          const data = response?.data;
          if ([data?.wmPoiId, data?.shopId, data?.poiId, data?.shop_id, data?.poi_id]
              .some(id => id != null && String(id) !== expectedShop)) {
            record.conflict = true;
            return;
          }
          if (typeof data?.taskId !== 'string' || !/^\d{1,32}$/.test(data.taskId)) return;
          record.receipt = { id: data.taskId, shop: expectedShop, all: data.scope === 'all_products' };
        } catch { /* Unreadable response is not a receipt. */ }
      };
    } catch { /* Observation must not interfere with the page's requests. */ }
  }
  function trackOpen(method, url, ...args) {
    requests.set(this, { method, url });
    return open.call(this, method, url, ...args);
  }
  function trackSend(body) {
    const meta = requests.get(this);
    const accept = meta && observe(meta.method, meta.url, body);
    if (accept) this.addEventListener('load', () => accept(this.status, this.response), { once: true });
    return send.apply(this, arguments);
  }
  function trackFetch(input, init) {
    const accept = observe(init?.method ?? input?.method, input?.url ?? input, init?.body);
    const pending = originalFetch.apply(this, arguments);
    if (accept) pending.then(r => r.clone().text().then(text => accept(r.status, text))).catch(() => {});
    return pending;
  }
  try {
    proto.open = trackOpen;
    proto.send = trackSend;
    frame.fetch = trackFetch;
    buttons[0].click();
    await new Promise(resolve => setTimeout(resolve, 12000));
  } finally {
    if (proto.open === trackOpen) proto.open = open;
    if (proto.send === trackSend) proto.send = send;
    if (frame.fetch === trackFetch) frame.fetch = originalFetch;
  }
  if (observed.length > 1 || observed.some(r => r.conflict || (r.shop && r.shop !== expectedShop))) return null;
  return { mode: 'night', pageProducts, dialogProducts, receipt: observed[0]?.receipt ?? null };
}

export function nightSubmissionExpression(required) {
  return '(' + submitNight.toString() + ')(root, modal, ' + JSON.stringify(shop) + ', ' + JSON.stringify(required) + ')';
}

// Runs in the existing merchant frame. Never copy the handler response into logs.
export function submissionFacts(response) {
  const body = response?.data ?? response;
  const raw = body?.taskId ?? body?.task_id;
  const id = typeof raw === 'string' || Number.isSafeInteger(raw) ? String(raw) : '';
  if (!/^\d{1,32}$/u.test(id)) return null;
  const store = body.shopId ?? body.shop_id ?? body.poiId ?? body.poi_id;
  return { id, shop: store == null ? null : String(store), all: body.scope === 'all_products' };
}

// The history list contains 19-digit strings. Number conversion loses identity.
export function rowFacts(row) {
  let node = row[Object.keys(row).find(key => /^__react(Fiber|InternalInstance)/.test(key))];
  for (let depth = 0; node && depth < 20; depth++, node = node.return) {
    const record = node.memoizedProps?.record;
    if (!record?.id) continue;
    const id = typeof record.id === 'string' || Number.isSafeInteger(record.id) ? String(record.id) : '';
    return {
      id: /^\d{1,32}$/.test(id) ? id : null,
      source: record.source_poi == null ? null : String(record.source_poi),
      target: record.target_poi == null ? null : String(record.target_poi),
    };
  }
  return {};
}

function onlyShop(task) {
  return task.source === shop && task.target === shop;
}

function taskHash(id) {
  return createHash('sha256').update(['catalog-task-v1', shop, id].join('\0')).digest('hex');
}

// Claim before the only submit. A lost response must never trigger a second click.
export function nightExport(state, day) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
    throw new Error('无效的日结业务日');
  const name = join(state, 'night_export_' + day);
  const claim = name + '.claim.json', matched = name + '.matched.json';
  const save = (file, data) => writeFileSync(file, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
  return {
    reserve() {
      try { save(claim, { day, started: Date.now() }); return true; }
      catch (error) { if (error.code !== 'EEXIST') throw error; return false; }
    },
    remember(evidence) {
      if (!evidence.same_store || !evidence.task_fingerprint)
        throw new Error('无法绑定本店日结下载任务，禁止重复提交');
      save(matched, { day, evidence });
    },
    resume(rows) {
      let record;
      try { record = JSON.parse(readFileSync(matched, 'utf8')); }
      catch { throw new Error('已尝试提交本日下载，回执不明确，请核对下载历史，不自动重提'); }
      const evidence = record.evidence;
      const hits = rows.filter(t => t.id && onlyShop(t) && t.href && /生成成功/.test(t.status)
        && taskHash(t.id) === evidence.task_fingerprint && t.operationTime === evidence.task_time);
      if (record.day !== day || evidence.same_store !== true || hits.length !== 1)
        throw new Error('原日结下载任务无法唯一定位，不自动重提');
      return { task: hits[0], evidence };
    }
  };
}

export function selectDownload(before, after, submission, startedAt) {
  const known = new Set(before.map(t => t.id).filter(Boolean));
  const knownKeys = new Set(before.map(t => t.key));
  const unresolvedKeys = new Set(before.filter(t => !t.id).map(t => t.key));
  const receipt = submission.receipt;
  if (receipt && (known.has(receipt.id) || (receipt.shop != null && receipt.shop !== shop)))
    throw new Error('提交回执与预期门店或任务不一致');
  const fresh = after.filter(t => t.id
    ? !known.has(t.id) && !unresolvedKeys.has(t.key)
    : !knownKeys.has(t.key));
  const candidates = fresh.filter(t => t.time >= startedAt - 5000 && t.time <= Date.now() + 5000);
  const matches = receipt ? candidates.filter(t => t.id === receipt.id) : candidates;
  if (matches.length !== 1) {
    if (matches.length > 1) throw new Error('同时出现多个新任务，无法确定本次导出');
    return null;
  }
  const [task] = matches;
  if ([task.source, task.target].some(value => value != null && value !== shop))
    throw new Error('下载任务门店与本店不符');
  if (/失败/.test(task.status)) throw new Error('美团库存导出任务失败');
  if (!/生成成功/.test(task.status) || !task.href) return null;

  const completeHistory = before.length > 0 && before.length === known.size &&
    after.every(t => t.id) && new Set(after.map(t => t.id)).size === after.length;
  const sameStore = onlyShop(task);
  const singleNew = completeHistory && fresh.length === 1;
  return { task, evidence: {
    version: 1,
    task_fingerprint: task.id && sameStore ? taskHash(task.id) : null,
    submission_fingerprint: receipt ? taskHash(receipt.id) : null,
    same_store: sameStore,
    single_new: singleNew,
    task_time: task.operationTime,
    page_products: submission.pageProducts,
    dialog_products: submission.dialogProducts,
    scope: receipt?.all && receipt.shop === shop && singleNew && sameStore ? 'all_products' : 'unknown',
  } };
}

