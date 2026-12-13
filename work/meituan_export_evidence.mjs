import { createHash } from 'node:crypto';

const shop = '34264452';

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

