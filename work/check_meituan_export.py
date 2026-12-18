"""Compare the local night workbook against existing shop downloads, never create one."""
from argparse import ArgumentParser
from datetime import timedelta
from hashlib import sha256
import json
import re
import subprocess
from time import sleep

from read_meituan_gallery import GUARD, READ, merchant
from check_night import INVENTORY, load_night
from verify_catalog_delivery import batch_day, export_fingerprint

LIMIT = 16 * 1024 * 1024
OPEN_HISTORY = GUARD + """
const links = [...d.querySelectorAll('a')].filter(a=>a.innerText.trim()==='下载全部商品');
if (links.length !== 1) return false;
links[0].click();
return true;
"""
HISTORY = GUARD + r"""
const modal = [...d.querySelectorAll('.roo-modal')].find(m=>m.innerText.includes('新增下载文件'));
const rows = [...(modal?.querySelectorAll('tbody tr') || [])];
if (!rows.length) {
    const title = modal?.querySelector('p[class*="Download-history_title"]');
    if (title?.innerText.trim() === '下载任务列表' && title.querySelector('.roo-icon-chevron-down-new')
        && !title.closest('button,a')) title.click();
    return [];
}
const result = [];
for (const row of rows) {
    const cells = [...row.querySelectorAll('td')].map(c=>c.innerText.trim());
    if (!cells[1]?.startsWith('DAY ')) continue;
    let n = row[Object.keys(row).find(k=>/^__react(Fiber|InternalInstance)/.test(k))];
    let record;
    for(let i=0;n && i<20;i++,n=n.return) {
        if(n.memoizedProps?.record?.id){record=n.memoizedProps.record; break;}
    }
    if (!record || !/^\d+$/.test(String(record.id)) ||
        (typeof record.id === 'number' && !Number.isSafeInteger(record.id)) ||
        ![record.source_poi,record.target_poi].every(v=>String(v)==='34264452')) return null;
    const links = row.querySelectorAll('a[href]');
    if (cells[0] !== '下载搜索商品' || !cells[2]?.includes('生成成功') || links.length !== 1) return null;
    result.push({id:String(record.id), time:cells[1].slice(-8), href:links[0].href});
}
return result;
"""

def remote_bytes(url):
    if not re.fullmatch(r"https://s3plus[.]sankuai[.]com/[a-zA-Z0-9_./%+=&~-]+[.]xlsx(?:[?][a-zA-Z0-9_./%+=&~-]+)?", url):
        raise ValueError("不支持的文件来源")
    result = subprocess.run(
        ["curl", "-q", "-fs", "--max-filesize", str(LIMIT), "--proto", "=https",
         "--max-time", "18", "--write-out", "\n%{http_code}", "--config", "-"],
        input=f'url = "{url}"\n'.encode("ascii"), stderr=subprocess.DEVNULL,
        stdout=subprocess.PIPE, timeout=23)
    raw, _, status = result.stdout.rpartition(b"\n")
    if result.returncode or status != b"200" or not raw.startswith(b"PK\x03\x04") or len(raw) > LIMIT:
        raise ValueError("下载不完整")
    return raw


def remote_hash(url):
    return sha256(remote_bytes(url)).hexdigest()


def match_history(rows, fingerprint, fetch=remote_hash):
    if not 1 <= len(rows) <= 10 or len({row["id"] for row in rows}) != len(rows):
        raise ValueError("未找到可核对的唯一任务集合")
    matched = []
    for row in rows:
        if not re.fullmatch(r"[0-9]{2}:[0-9]{2}:[0-9]{2}", row["time"]):
            raise ValueError("时间格式异常")
        if fetch(row["href"]) == fingerprint:
            matched.append(row)
    selected = matched[0] if len(matched) == 1 else None
    fingerprint = None
    if selected:
        fingerprint = sha256("\0".join(("catalog-task-v1", "34264452", selected["id"])).encode("ascii")).hexdigest()
    return ({"existingFiles": len(rows), "matchingFiles": len(matched),
             "uniqueTime": selected["time"] if selected else None, "deliveryVerified": False}, fingerprint)


def shared_match(rows, target, evidence):
    # Match the task already downloaded by inventory. Never download again.
    hits = [r for r in rows if sha256("\0".join(("catalog-task-v1", "34264452", r["id"]))
                                      .encode("ascii")).hexdigest() == evidence["task_fingerprint"]]
    return len(hits) == 1 and target + " " + hits[0]["time"] == evidence.get("task_time")


def history_rows(target):
    with merchant() as evaluate:
        def until(script):
            for _ in range(32):
                result = evaluate(script)
                if result:
                    return result
                sleep(.5)
            raise ValueError("商品列表或历史任务不完整")
        # The first render can still be replaced by the shop's initial list refresh.
        until(READ)
        sleep(2)
        until(READ)
        until(OPEN_HISTORY)
        script = HISTORY.replace("DAY", target)
        rows = until(script)
        sleep(1)
        if rows != evaluate(script):
            raise ValueError("下载列表仍在变化")
    return rows


def check(day, *, shared=None):
    target = (batch_day(day) + timedelta(days=1)).strftime("%Y.%m.%d")
    path = INVENTORY / f"{day} 美团导出商品库存情况.xlsx"
    size = path.stat().st_size
    if path.resolve(strict=True) != path or not 0 < size <= LIMIT:
        raise ValueError("原表路径或大小异常")
    fingerprint = export_fingerprint(path, size)
    rows = history_rows(target)
    if shared is not None:
        return {"historyMatched": fingerprint == shared["sha256"] and shared_match(rows, target, shared)}
    report, expected = match_history(rows, fingerprint)
    try:
        report["download"] = load_night(day, expected_task=expected)[2]["download"]
        report["healthyNight"] = True
    except (ValueError, OSError, KeyError):
        report["healthyNight"] = False
    if export_fingerprint(path, size) != fingerprint:
        raise ValueError("原表已变")
    return report


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--business-day", required=True)
    args = parser.parse_args()
    try:
        report = check(args.business_day)
        print(json.dumps(report))
        if not report["uniqueTime"] or not report["healthyNight"]:
            parser.exit(2)
    except Exception:
        parser.exit(1, "无法完成既有文件对照，请检查本店商品页、历史成功记录和当日原表。未签发凭证。\n")

