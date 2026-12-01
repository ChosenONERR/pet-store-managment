import { openPetstarMerchantTab, releasePetstarMerchantTab } from './meituan_browser_context.mjs';

const PROXY = 'http://localhost:3456';
const MERCHANT_URL = 'https://shangoue.meituan.com/';
const PROXY_TIMEOUT_MS = Number(process.env.MEITUAN_PROXY_TIMEOUT_MS || 60000);
const RESOURCE_TIMEOUT_MS = Number(process.env.MEITUAN_PROMOTION_RESOURCE_TIMEOUT_MS || 60000);
const DEBUG = process.env.MEITUAN_PROMOTION_DEBUG === '1';
const debug = (message) => { if (DEBUG) process.stderr.write(`[promotion] ${message}\n`); };

function parseArgs(argv) {
  const result = {};
  for (let i = 2; i < argv.length; i += 1) {
    if (argv[i] === '--date') result.date = argv[++i];
  }
  return result;
}

function getShanghaiDate(offsetDays = 0) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date()).filter((part) => part.type !== 'literal').map((part) => [part.type, part.value]));
  return new Date(Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + offsetDays))
    .toISOString().slice(0, 10);
}

function getShanghaiHour() {
  return Number(new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23',
  }).format(new Date()));
}

function assertDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) throw new Error('--date must use YYYY-MM-DD');
  const today = getShanghaiDate();
  const isRecovery = value < today;
  if (value > today || value < getShanghaiDate(-7)) {
    throw new Error(`Promotion history automatic recovery window exceeded: ${value}`);
  }
  return { today, isRecovery };
}

async function proxy(path, options = {}) {
  const response = await fetch(`${PROXY}${path}`, {
    ...options,
    signal: options.signal || AbortSignal.timeout(PROXY_TIMEOUT_MS),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`CDP proxy request failed: ${response.status} ${body}`);
  const data = JSON.parse(body);
  if (data.error) throw new Error(data.error);
  return data;
}

async function evaluate(targetId, expression) {
  const result = await proxy(`/eval?target=${encodeURIComponent(targetId)}`, {
    method: 'POST', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: expression,
  });
  return result.value;
}

async function waitFor(targetId, expression, timeoutMs = 45000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try {
      if (await evaluate(targetId, expression)) return;
      lastError = null;
    } catch (error) { lastError = error; }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for promotion page${lastError ? `: ${lastError.message}` : ''}`);
}

async function waitForPromotionRoute(targetId, timeoutMs = 60000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const targets = await proxy('/targets');
    const target = targets.find((item) => item.targetId === targetId);
    if (target?.url) {
      let route = null;
      try { route = decodeURIComponent(new URL(target.url).hash.slice(1)); }
      catch { route = null; }
      if (/^https:\/\/waimaieapp\.meituan\.com\/ad\/v1\/(?:pc|rpc)(?:[/?#]|$)/.test(route || '') &&
          /#\/(?:index|account)(?:[/?#]|$)/.test(route || '')) return route;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('Timed out waiting for promotion route');
}

function isAuthenticatedPromotionPortalUrl(value) {
  return /^https:\/\/shangoue\.meituan\.com\/#https:\/\/waimaieapp\.meituan\.com\/ad\/v1\/(?:pc|rpc)(?:[/?#]|$)/.test(String(value || ''));
}

function withPromotionPage(portalUrl, page) {
  if (!isAuthenticatedPromotionPortalUrl(portalUrl)) {
    throw new Error('Authenticated promotion portal URL is unavailable');
  }
  const innerHashIndex = String(portalUrl).lastIndexOf('#/');
  if (innerHashIndex < 0) throw new Error('Could not locate promotion portal inner route');
  return `${String(portalUrl).slice(0, innerHashIndex)}${page}`;
}

async function openAuthenticatedPromotionPortal() {
  const opened = await openPetstarMerchantTab(MERCHANT_URL);
  const targetId = opened.targetId;
  if (!targetId) throw new Error('Could not create Meituan merchant tab');
  try {
    await waitFor(targetId, `!!document.querySelector('li[data-key="Ori.WMAdvert"]')`, RESOURCE_TIMEOUT_MS);
    const clicked = await evaluate(targetId, `(() => {
      const entry = document.querySelector('li[data-key="Ori.WMAdvert"]');
      if (!entry) return false;
      entry.click();
      return true;
    })()`);
    if (!clicked) throw new Error('Could not open Meituan promotion portal');
    await waitForPromotionRoute(targetId, RESOURCE_TIMEOUT_MS);
    const targets = await proxy('/targets');
    const promoted = targets.find((item) => item.targetId === targetId);
    if (!promoted || !isAuthenticatedPromotionPortalUrl(promoted.url)) {
      throw new Error('Meituan promotion portal did not provide an authenticated route');
    }
    return { ...opened, url: promoted.url };
  } catch (error) {
    await releasePetstarMerchantTab(opened);
    throw error;
  }
}

async function captureJsonResource(targetId, pageUrl, pathFragment, timeoutMs = RESOURCE_TIMEOUT_MS) {
  debug(`capture start ${pathFragment}`);
  try {
    // The shared CDP proxy owns the single browser WebSocket. Reuse its capture
    // endpoint instead of opening a competing DevTools connection.
    const captured = await proxy(
      `/capture?url=${encodeURIComponent(pageUrl)}&fragment=${encodeURIComponent(pathFragment)}&timeout=${timeoutMs}`,
      { signal: AbortSignal.timeout(timeoutMs + 10000) },
    );
    const body = captured.base64Encoded
      ? Buffer.from(captured.body || '', 'base64').toString('utf8')
      : String(captured.body || '');
    debug(`capture complete ${pathFragment}`);
    return JSON.parse(body);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`Promotion API did not return JSON: ${pathFragment}`);
    throw error;
  }
}

function walk(value, visitor, path = '') {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, visitor, `${path}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  visitor(value, path);
  for (const [key, child] of Object.entries(value)) walk(child, visitor, path ? `${path}.${key}` : key);
}

function findHomepageTotal(response) {
  if (response?.code !== 0) throw new Error('Promotion homepage API did not report success');
  const candidates = [];
  walk(response, (object, path) => {
    for (const [key, value] of Object.entries(object)) {
      if (key === 'total' && value != null && String(value).trim() !== '' && Number.isFinite(Number(value))) candidates.push({ path: path ? `${path}.${key}` : key, value: Number(value) });
    }
  });
  const preferred = candidates.find((item) => /(^|\.)data\.total$/.test(item.path))
    || candidates.find((item) => /account.*total/i.test(item.path))
    || (candidates.length === 1 ? candidates[0] : null);
  if (!preferred || preferred.value < 0) {
    throw new Error(`Could not uniquely locate homepage promotion total; candidates=${candidates.map((item) => item.path).join(',')}`);
  }
  return preferred.value / 100;
}

function findHistorySpend(response, date, isRecovery) {
  if (response?.code !== 0) throw new Error('Promotion history API did not report success');
  const { count, flowVoList } = response.data || {};
  if (!Array.isArray(flowVoList) || !Number.isSafeInteger(count) || count < flowVoList.length ||
      (count > 0 && flowVoList.length === 0)) {
    throw new Error('Unexpected promotion history response shape');
  }
  const matches = [];
  let previousDate = null;
  for (const row of flowVoList) {
    const time = row?.date;
    const day = typeof time === 'string' ? time.slice(0, 10) : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || (previousDate && previousDate < day) ||
        typeof row.reason !== 'string' || !row.reason.trim()) {
      throw new Error('Promotion history has malformed or unordered ledger rows');
    }
    previousDate = day;
    if (day === date && /推广消费/.test(row.reason)) {
      if (!Number.isFinite(row.amount) || typeof row.unDebit !== 'boolean') {
        throw new Error(`Invalid promotion history amount or settlement flag for ${date}`);
      }
      matches.push({ amount: Math.abs(row.amount), provisional: row.unDebit });
    }
  }
  // The account page loads the newest ledger page first. A truncated page can
  // only prove uniqueness or absence if it reaches past the day's boundary.
  if (isRecovery && count !== flowVoList.length && !(previousDate && previousDate < date)) {
    throw new Error(`Promotion history row for ${date} was not found or verified; returned page does not cover the whole day`);
  }
  // On the current day the running total can accompany a settled row.
  const provisional = matches.filter((item) => item.provisional);
  if (!isRecovery && provisional.length === 1) return provisional[0];
  if (matches.length === 1) return matches[0];
  if (matches.length !== 0) {
    throw new Error(`Expected one promotion history row for ${date}, found ${matches.length}`);
  }
  // Today's separate account total must confirm zero.
  return isRecovery ? { amount: 0, provisional: false, noSpend: true } : null;
}

async function main() {
  const args = parseArgs(process.argv);
  const dateMode = assertDate(args.date);
  await proxy('/health');
  const promotionPortal = await openAuthenticatedPromotionPortal();
  try {
    const historyUrl = withPromotionPage(promotionPortal.url, '#/account?scrollConsume=true');
    const historyResponse = await captureJsonResource(promotionPortal.targetId, historyUrl, '/ad/v3/flow/r/history');
    const historySpend = findHistorySpend(historyResponse, args.date, dateMode.isRecovery);
    if (dateMode.isRecovery && historySpend.provisional) {
      throw new Error(`Promotion history row for ${args.date} is not settled yet`);
    }

    let accountTotal = historySpend?.amount;
    if (!dateMode.isRecovery) {
      const homepageUrl = withPromotionPage(promotionPortal.url, '#/index');
      const homepage = await captureJsonResource(promotionPortal.targetId, homepageUrl, '/ad/v4/homepage/account/info');
      accountTotal = findHomepageTotal(homepage);
      if (getShanghaiDate() !== args.date) throw new Error('Promotion account date changed during capture');
      if (!historySpend && accountTotal !== 0) throw new Error(`Promotion history row for ${args.date} was not found; missing is not zero`);
    }
    if (!dateMode.isRecovery && historySpend && Math.abs(accountTotal - historySpend.amount) > 0.01) {
      throw new Error(`Promotion totals disagree: homepage=${accountTotal.toFixed(2)}, history=${historySpend.amount.toFixed(2)}`);
    }
    const capturedAmount = dateMode.isRecovery ? historySpend.amount : accountTotal;

    await new Promise((resolve) => process.stdout.write(JSON.stringify({
      ok: true,
      date: args.date,
      amount: Number(capturedAmount.toFixed(2)),
      provisional: !dateMode.isRecovery,
      recovery_capture: dateMode.isRecovery,
      history_un_debited: !dateMode.isRecovery,
      captured_at: new Date().toISOString(),
      evidence: dateMode.isRecovery
        ? [historySpend.noSpend ? 'promotion_history_no_spend' : 'promotion_history_table']
        : (historySpend ? ['homepage_account_total', 'promotion_history_table'] : ['homepage_account_total', 'no_matching_history_row']),
    }), resolve));
  } finally {
    await releasePetstarMerchantTab(promotionPortal);
  }
}

main().catch((error) => {
  process.exitCode = 1;
  process.stderr.write(`${error.stack || error.message}\n`);
});
