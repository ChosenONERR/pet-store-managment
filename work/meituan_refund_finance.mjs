import { pathToFileURL } from 'node:url';
import { openPetstarMerchantTab, releasePetstarMerchantTab } from './meituan_browser_context.mjs';

const financeUrl = 'https://shangoue.meituan.com/#/page/finance/pc#/orderSearch';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function verifyRefundFinanceRows(rows, orderDate, dailyOrderNo) {
  const date = String(orderDate);
  const dayNo = String(dailyOrderNo);
  if (!/^20\d\d-\d\d-\d\d$/.test(date) || !/^\d{1,5}$/.test(dayNo) || rows.length !== 2) return null;
  const read = (entry) => {
    if (entry.length < 5 || !/^(?:已结算|未结算)$/.test(entry[4])) return null;
    const match = entry[3].match(/^([+-]?)\s*[¥￥]\s*(\d+(?:,\d{3})*)\.(\d{2})$/);
    if (!match) return null;
    const cents = (Number(match[2].replaceAll(',', '')) * 100 + Number(match[3])) * (match[1] === '-' ? -1 : 1);
    const time = entry[1].match(/^(20\d\d-\d\d-\d\d \d\d:\d\d:\d\d)\s*(?:#\s*(\d+))?$/);
    return time && Number.isSafeInteger(cents) ? { cents, time: time[1], daily: time[2], status: entry[4] } : null;
  };
  const sales = rows.filter((row) => row[0] === '闪购订单');
  const refunds = rows.filter((row) => row[0] === '订单退款');
  if (sales.length !== 1 || refunds.length !== 1) return null;
  const sale = read(sales[0]);
  const refund = read(refunds[0]);
  if (!sale || !refund || sale.daily !== dayNo || sale.time.slice(0, 10) !== date ||
      refund.time < sale.time || sale.cents <= 0 || refund.cents >= 0 || -refund.cents > sale.cents) return null;
  if (/退货运费|取退费|售后配送费/.test(refunds[0][2])) return null;
  return {
    baseAmount: sale.cents / 100, merchantReversal: -refund.cents / 100,
    bookedAt: refund.time, settlementStatus: refund.status,
  };
}

async function evalPage(id, code) {
  const response = await fetch(`http://localhost:3456/eval?target=${encodeURIComponent(id)}`, {
    method: 'POST', headers: { 'content-type': 'text/plain; charset=utf-8' }, body: code,
    signal: AbortSignal.timeout(9000),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error('财务页面未就绪');
  return result.value;
}

async function readRefundFinance(candidate) {
  const { orderNo, orderDate, dailyOrderNo } = candidate;
  if (!/^\d{18,20}$/.test(orderNo)) return null;
  const opened = await openPetstarMerchantTab(financeUrl, { newTabOnly: true, timeoutMs: 15000 });
  const id = opened.targetId;
  try {
    const until = Date.now() + 10000;
    let started = false;
    while (!started && Date.now() < until) {
      started = await evalPage(id, `(() => {
        const d = document.querySelector('#hashframe')?.contentDocument;
        if (!d || !location.hash.includes('orderSearch')) return false;
        const input = [...d.querySelectorAll('input')].find(x => x.placeholder === '输入订单编号');
        const button = [...d.querySelectorAll('button')].find(x => x.textContent.trim() === '查询');
        if (!input || !button || button.disabled) return false;
        const records = [...d.querySelectorAll('tbody tr')].some(row => /闪购订单|订单退款/.test(row.innerText));
        if (records || input.value) throw new Error('财务查询不是空白初始页');
        const frame = d.defaultView;
        Object.getOwnPropertyDescriptor(frame.HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(orderNo)});
        input.dispatchEvent(new frame.Event('input', { bubbles: true }));
        input.dispatchEvent(new frame.Event('change', { bubbles: true }));
        if (input.value !== ${JSON.stringify(orderNo)}) return false;
        button.click();
        return true;
      })()`);
      if (!started) await pause(350);
    }
    if (!started) return null;
    const deadline = Date.now() + 7500;
    let last = '';
    while (Date.now() < deadline) {
      const rows = await evalPage(id, `(() => {
        const d = document.querySelector('#hashframe')?.contentDocument;
        if (!d || !location.hash.includes('orderSearch') || ![...d.querySelectorAll('input')].some(x => x.value === ${JSON.stringify(orderNo)})) return [];
        if ([...d.querySelectorAll('a[aria-label="Next"]')].some(x => x.getAttribute('aria-disabled') !== 'true' && !x.closest('[class*="disabled"]'))) return [];
        const tables = [...d.querySelectorAll('table')];
        const body = tables.filter(table => table.querySelector('tbody td') && /交易类型.*结算金额/s.test(table.innerText));
        if (body.length !== 1) return [];
        return [...body[0].querySelectorAll('tbody tr')].map(row => [...row.querySelectorAll('td')].map(td => td.innerText.trim()));
      })()`);
      const evidence = verifyRefundFinanceRows(rows, orderDate, dailyOrderNo);
      if (evidence && JSON.stringify(rows) === last) return evidence;
      last = JSON.stringify(rows);
      await pause(450);
    }
    return null;
  } finally {
    await releasePetstarMerchantTab(opened);
  }
}

async function main() {
  const input = [];
  for await (const chunk of process.stdin) input.push(chunk);
  const targets = JSON.parse(Buffer.concat(input).toString('utf8').replace(/^\uFEFF/, ''));
  if (!Array.isArray(targets) || targets.length > 2) throw new Error('财务回查每轮最多两单');
  const results = [];
  for (const row of targets) {
    try { results.push({ orderNo: row.orderNo, evidence: await readRefundFinance(row) }); }
    catch { results.push({ orderNo: row.orderNo, evidence: null }); }
  }
  process.stdout.write(JSON.stringify(results));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => { process.stderr.write(error.message); process.exitCode = 1; });
}
