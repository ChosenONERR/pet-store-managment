"""Read shop product list metadata; never open editor controls or submit an export."""
from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
from tempfile import mkdtemp
from PIL import Image
from contextlib import contextmanager
import json
from pathlib import Path
import re
import subprocess
import sys
from time import monotonic, sleep
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "storefront"))
from import_catalog import clean
from prepare_shop_review import visible, write_new
from gallery_delta import PREVIEW, local_file, scan
from meituan_gallery_cache import MAX_BYTES, PUBLIC_IMAGE, public_get, read_gallery
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "storefront/v2"))
from sync_gallery import REFERENCE_BINDING, baseline, category_digest, display_digest, prepare_display

PAGE = "https://shangoue.meituan.com/#/reuse/sc/product/page/list/product/list"
GUARD = r"""const d = document.querySelector("#hashframe")?.contentDocument;
if (location.origin !== "https://shangoue.meituan.com" || !location.hash.includes("/product/list") ||
    !document.body.innerText.includes("宠速星宠物用品店（环常南路店）") ||
    !d?.body?.innerText.includes("下载全部商品")) return null;
const nav = d.querySelector(".roo-pagination");
const page = Number(nav?.querySelector("li.active")?.innerText);
"""
READ = GUARD + r"""
const total = Number(d.body.innerText.match(/全部\s+(\d+)/)?.[1]);
if (!page || !total) return null;
const rows = [];
let tree;
if (typeof checkCategories !== "undefined") {
    const root = d.querySelector('input[placeholder*="分类名称"]')?.closest('[class$="index_tagList"]');
    const label = [...(root?.querySelectorAll("*") || [])].reverse()
        .find(e=>e.innerText?.includes("全部") && e.innerText.includes(String(total)));
    if (!label) return null;
    let n = label[Object.keys(label).find(k=>/^__react(Fiber|InternalInstance)/.test(k))];
    for (let i=0; n && i<48; i++,n=n.return) {
        const menu = n.memoizedProps?.children;
        if (!Array.isArray(menu) || !menu.some(m=>m?.props?.children?.props?.item?.name)) continue;
        const cats = menu.filter(m=>Number(m.key)>0).map(m=>m.props.children.props.item);
        if (!cats.length) continue;
        tree = cats.map(c=>[c.id,c.name,(c.children||[]).map(sub=>[sub.id,sub.name])]);
        break;
    }
    if (!tree) return null;
}
const body = d.querySelector('tbody tr[data-row-key] img')?.closest('tbody');
if (!body) return null;
for (const tr of body.querySelectorAll(':scope > tr[data-row-key]')) {
    const img = tr.querySelector("img");
    if (!img) return null;
    let node = img[Object.keys(img).find(k=>/^__react(Fiber|InternalInstance)/.test(k))];
    let product;
    for (let i=0; node && i<14; i++,node=node.return) {
        const p = node.memoizedProps?.product;
        if (Array.isArray(p?.skuList) && Array.isArray(p.pictureList)) { product=p; break; }
    }
    if (!product || String(product.id) !== tr.dataset.rowKey) return null;
    const {id,name,picture,pictureList,skuList} = product;
    rows.push({id,name,cover:picture?.split("@")[0],images:pictureList,
        emptyGallery:picture === "" && pictureList.length === 10 && pictureList.every(value=>value === ""),
        tags: tree && product.tagList?.map(t=>[t.id,t.name,t.level,t.parent_id,t.valid]),
        tagCount: tree && product.tagCount,
        specs:skuList.map(s=>({id:s.id, spec:s.specName, code:s.sourceFoodCode,
            ...(typeof checkOffers !== "undefined" ? {stock:s.stock, price:s.price?.value,
                unit:s.price?.unit, minimum:s.skuMinOrderCount, discount:s.discountPrice} : {})}))});
}
return {page,total,rows,tree};
"""
NEXT = GUARD + """
if (page !== EXPECTED) return false;
const next = nav.querySelector('li:not(.disabled) a[aria-label="Next"]');
if (!next) return false;
next.click();
return true;
"""


def proxy(path, expression=None):
    args = ["curl", "-q", "-fsS", "--noproxy", "*", "--max-time", "30", "http://127.0.0.1:3456/" + path]
    if expression:
        args += ["-H", "Content-Type: text/plain; charset=utf-8", "--data-binary", "@-"]
    reply = subprocess.run(args, input=expression.encode() if expression else None,
                           stderr=subprocess.DEVNULL, stdout=subprocess.PIPE, timeout=35, check=True)
    return json.loads(reply.stdout)


@contextmanager
def merchant():
    tab = proxy("new?url=" + quote(PAGE, safe=""))["targetId"]
    if not re.fullmatch("[0-9a-fA-F]{32}", tab):
        raise ValueError("标签页异常")
    try:
        yield lambda script: proxy("eval?target=" + tab, "(()=>{" + script + "})()")["value"]
    finally:
        proxy("close?target=" + tab)


def preview_order(evaluate, page, product, *, read=READ):
    """Confirm an unusual slot layout using the shop's read-only thumbnail preview."""
    key = product["id"]
    if not re.fullmatch(r"[0-9]{1,16}", str(key)):
        return None
    locate = GUARD + """
    if(page!==EXPECTED)return null;
    const rows=[...d.querySelectorAll('tbody tr[data-row-key]')].filter(e=>e.dataset.rowKey==='KEY');
    if(rows.length!==1)return null;
    const image=rows[0].querySelector('img');
    if(!image?.parentElement.className.includes('image_clickable'))return null;
    """.replace("EXPECTED", str(page)).replace("KEY", str(key))
    if not evaluate(locate + "image.scrollIntoView({block:'center'});return true;"):
        return None
    sleep(2 if page == 1 else 1)
    if not evaluate(locate + """
        if([...d.querySelectorAll('.roo-modal')].some(m=>m.textContent.includes('预览商品图片')))return false;
        image.parentElement.click();return true;
    """):
        return None
    modal = GUARD + """
    const layers=[...d.querySelectorAll('.roo-modal')].filter(m=>m.textContent.includes('预览商品图片'));
    const m=layers.find(m=>!layers.some(other=>other!==m && m.contains(other)));
    """
    # Two equal partial renders do not establish the order of the complete group.
    expected = sum(url != "" for url in product["images"])
    previous = None
    for _ in range(24):
        sleep(.5)
        current = evaluate(modal + """
            if(!m)return null;
            const imgs=[...m.querySelectorAll('.roo-wand-picture-upload-image img')];
            return imgs.length && imgs.every(i=>i.complete && i.naturalWidth>0)
              ? imgs.map(i=>i.src.split('@')[0]) : null;
        """)
        if current and len(current) == expected and current == previous:
            break
        previous = current
    else:
        current = None
    closed = evaluate(modal + r"""
        if(!m)return 'absent';
        const buttons=[...m.querySelectorAll('button')].filter(b=>b.textContent.replace(/\s/g,'')==='取消');
        if(buttons.length!==1)return false;
        buttons[0].click();return true;
    """)
    if closed == "absent":
        current = None
    if not closed:
        raise ValueError("无法确认预览已关闭，停止本次读取")
    for _ in range(10):
        sleep(.4)
        if evaluate(modal + "return !layers.length;"):
            break
    else:
        raise ValueError("预览窗口未退出，停止本次读取")
    after = evaluate(read)
    if not after or after["page"] != page or not any(
            all(p.get(k) == product.get(k) for k in ("id", "name", "specs", "images", "cover"))
            for p in after["rows"]):
        raise ValueError("预览期间商品已变")
    return current


def layout_issue(images):
    if len(images) != 10:
        return "layout"
    if "" in images and any(images[images.index(""):]):
        return "gap"
    return None


def confirmed_order(product):
    images = product["images"]
    preview = product.get("preview")
    if len(images) not in (9, 10) or not images[0] or not preview:
        return False
    links = [url for url in images if url != ""]
    if not all(isinstance(url, str) and PUBLIC_IMAGE.fullmatch(url) for url in links + preview):
        return False
    return ([url.removeprefix("http:").removeprefix("https:") for url in links]
            == [url.removeprefix("http:").removeprefix("https:") for url in preview])


def collect(evaluate, *, categories=None, preview_ids=(), check_offers=False):
    items, seen, total = {}, set(), None
    preview_count = 0
    script = READ if categories is None else "const checkCategories=true;" + READ
    if check_offers:
        script = "const checkOffers=true;" + script
    for page in range(1, 101):
        deadline = monotonic() + 20
        while monotonic() < deadline:
            data = evaluate(script)
            if data and data["page"] == page:
                total = total or data["total"]
                if data["total"] != total or not 1 <= total <= 5000:
                    raise ValueError("商品总数变化")
                part = data["rows"]
                if len(part) == min(50, total - len(seen)) and not any(p["id"] in seen for p in part):
                    break
            sleep(0.65)
        else:
            raise ValueError(f"第 {page} 页未取得稳定的本店商品列表")
        if categories is not None:
            if not data.get("tree") or (page > 1 and data["tree"] != categories):
                raise ValueError("本店分类树缺失或翻页期间发生变化")
            if page == 1:
                categories.extend(data["tree"])
        if any(p.get("emptyGallery") for p in part):
            sleep(.5)
            again = evaluate(script)
            if not again or again["page"] != page or again["rows"] != part:
                raise ValueError("空图状态仍在变化")
        for product in part:
            if product["id"] in seen or not product["specs"]:
                raise ValueError("商品重复或缺少规格")
            seen.add(product["id"])
            if (preview_count < 4 and layout_issue(product["images"])
                    and any(str(spec["id"]) in preview_ids for spec in product["specs"])):
                preview_count += 1
                product["preview"] = preview_order(evaluate, page, product, read=script)
            for spec in product["specs"]:
                key = spec["id"]
                if type(key) is not int or not 0 < key < 2**53 or str(key) in items:
                    raise ValueError("规格身份重复或无效")
                items[str(key)] = (product, spec)
        if len(seen) == total:
            return items, total, page
        if not evaluate(NEXT.replace("EXPECTED", str(page))):
            raise ValueError("翻页不可用")
        sleep(1)
    raise ValueError("分页超出限制")


def match(row, product, spec, reasons=None):
    def skip(reason):
        if reasons is not None:
            reasons[reason] += 1

    if (str(spec["id"]) != row["id"] or "spec" not in spec
            or clean(spec["spec"]) != row["spec"] or clean(product["name"]) != row["name"]):
        return skip("identity")
    raw = clean(spec.get("code"))
    if row["code"]:
        if raw.lower().removeprefix("kw") != row["code"]:
            return skip("codeChanged")
    elif "_sourceCode" not in row or raw != row["_sourceCode"]:
        # Missing UI codes are omitted by JSON. Allow a blank only when the
        # same SKU in the independent workbook is also blank.
        return skip("unverifiedCode")
    images = list(product["images"])
    if product.get("emptyGallery") is True and product.get("cover") == "" and images == [""] * 10:
        return []
    issue = layout_issue(images)
    if issue:
        if not confirmed_order(product):
            return skip(issue)
        images = [url for url in images if url != ""]
    while images and images[-1] == "":
        images.pop()
    if not images or images[0] != product.get("cover"):
        return skip("cover")
    if not all(images):
        return skip("gap")
    if not all(isinstance(u, str) and PUBLIC_IMAGE.fullmatch(u) for u in images):
        return skip("unsupported")
    return images


def cache_batch(rows, linked, previous=None, *, get=public_get, categories=None):
    """Build a private v2 batch. The index covers only complete groups."""
    if not 1 <= len(rows) <= 40:
        raise ValueError("批次规格数异常")
    old, prior = {}, None
    if previous:
        if not re.fullmatch(r"gallery_fetch-[a-z0-9_]{8}", previous):
            raise ValueError("缓存批次名无效")
        prior = PREVIEW / previous
        index = local_file(prior, "index.json")
        if prior.resolve(strict=True) != prior:
            raise ValueError("缓存目录异常")
        old = json.loads(index.read_bytes())["resources"]

    binding = next(iter(rows.values()))["_binding"]
    if any(row["_binding"] != binding for row in rows.values()):
        raise ValueError("同次采集不能混用商品批次")
    base, rendered = baseline(), {}
    output = Path(mkdtemp(prefix="gallery_fetch-", dir=PREVIEW))
    now, entries = {}, []
    reused = transferred = failed = 0

    def lookup(digest):
        if prior is None:
            return None
        try:
            path = local_file(prior, digest + ".img")
            return path.read_bytes() if path.stat().st_size <= MAX_BYTES else None
        except (OSError, ValueError):
            return None

    def save(digest, raw):
        path = output / (digest + ".img")
        if not path.exists():
            with path.open("xb") as stream:
                stream.write(raw)

    for key, row in rows.items():
        if key != row["id"]:
            raise ValueError("规格错位")
        entry = {k: row[k] for k in ("id", "code", "name", "spec")}
        try:
            group = read_gallery(linked.get(key), old, lookup, save, get=get, checked=now)
            now.update(group["index"])
            transferred += group["bodyBytes"]
            reused += group["notModified"]
            display = prepare_display(output, row, group["versions"], base, rendered)
            entry.update(complete=True, versions=group["versions"], display=display,
                         images=[h + ".img" for h in group["versions"]])
            entry["displayDigest"] = display_digest(binding, entry)
        except (ValueError, OSError, subprocess.SubprocessError, Image.DecompressionBombError):
            failed += 1
            entry.update(complete=False, images=None)
        entries.append(entry)
    manifest = {"version": 2, "binding": binding, "products": entries}
    if categories:
        manifest["categories"] = categories
        manifest["categoryDigest"] = category_digest(binding, categories)
    write_new(output / "gallery_manifest.json", manifest)
    observed = scan(rows, [output])
    for entry in entries:
        if observed[entry["id"]]["images"] != entry.get("versions"):
            raise ValueError("图集回读失败")
    if failed < len(entries):
        write_new(output / "index.json", {"resources": now})
    return dict(batch=output.name, selected=len(entries), failed=failed, checked=len(now),
                notModified=reused, bodyBytes=transferred)


def selected_rows(deliveries, *, identities=None, active=None):
    from sync_catalog import candidate, reference_batch
    codes = {}
    if deliveries:
        payload = candidate(deliveries, gallery_codes=codes, identities=identities)
        if active is not None:
            report = payload["reports"][-1]
            inherited = report["retainedPaths"] or report["pendingPaths"]
            active.update({row["skuId"]: (dict(row, paths=None) if inherited else row)
                           for row in payload["sourceRows"]})
        snapshot, binding = payload["snapshot"], payload["chain"][-1]
    else:
        binding = REFERENCE_BINDING
        _, (audit, snapshot, _) = reference_batch()
        codes = {sku: spec.code for sku, spec in audit.specs.items()}
    return {p["id"]: dict(p, _binding=binding, _sourceCode=clean(codes[p["id"]]))
            for p in snapshot["products"] if visible(p)}


def tag_index(tree):
    index, paths, parents = {}, set(), set()
    for key, name, children in tree:
        if not name or name in parents or key in index:
            raise ValueError("一级分类重复或为空")
        parents.add(name)
        index[key] = (name, 1, None, None if children else name)
        for child, label in children:
            path = name + ">" + label
            if not label or child in index or path in paths:
                raise ValueError("二级分类重复或为空")
            paths.add(path)
            index[child] = (label, 2, key, path)
    if not parents or any(type(k) is not int or not 0 < k < 2**53 for k in index):
        raise ValueError("分类编号缺失或无效")
    return index


def tag_paths(product, index):
    tags = product.get("tags")
    if not tags or len(tags) != product.get("tagCount"):
        return None
    paths = []
    for key, name, level, parent, valid in tags:
        if valid != 1 or type(key) is not int or key not in index:
            return None
        label, depth, expected, path = index[key]
        if (level != depth or label != name or (depth == 2 and parent != expected)
                or not path or path in paths):
            return None
        paths.append(path)
    return paths


def compare_list(identities, active, reference, items, tree, *, categories=None):
    index = tag_index(tree)
    mismatch, kinds, bad_images = Counter(), Counter(), Counter()
    verified, parents = {}, {}
    for sku in identities.keys() & items.keys():
        product, spec = items[sku]
        parent = product.get("id")
        if type(parent) is not int or not 0 < parent < 2**53 or str(spec.get("id")) != sku:
            mismatch["parent"] += 1
            continue
        # Retain even off-shelf memberships to detect SKU reassignment on relisting.
        parents[sku] = sha256(f"petstar:parent:{parent}".encode()).hexdigest()
        name, variant, code = identities[sku]
        if name != clean(product["name"]) or "spec" not in spec or variant != clean(spec["spec"]):
            mismatch["identity"] += 1
            continue
        if code != clean(spec.get("code")):
            mismatch["code"] += 1
            continue
        if sku not in active:
            continue
        paths = tag_paths(product, index)
        if not paths:
            kinds["unresolved"] += 1
            continue
        if active[sku].get("paths") and set(active[sku]["paths"]) != set(paths):
            kinds["exportConflict"] += 1
            continue
        verified[sku] = paths
        old = reference.get(sku)
        if old and old["paths"]:
            kinds["same" if set(old["paths"]) == set(paths) else "changed"] += 1
        else:
            kinds["new"] += 1
        row = dict(active[sku], id=sku, _sourceCode=code)
        match(row, product, spec, bad_images)
    complete = identities.keys() == items.keys() and not mismatch and len(verified) == len(active)
    if complete and categories is not None:
        categories.update(tree=[[name, [sub for _, sub in children]] for _, name, children in tree],
                          paths=verified, skuParents=parents)
    return dict(onlyInFile=len(identities.keys() - items.keys()),
                onlyInList=len(items.keys() - identities.keys()), mismatched=dict(mismatch),
                active=len(active), matchedCategories=len(verified), categories=dict(kinds),
                parents=len(tree), children=len(index) - len(tree), galleryIssues=dict(bad_images),
                complete=complete)


def compare_night(day):
    from check_night import HISTORY, load_night
    from meituan_snapshot_check import compare_snapshot
    original = HISTORY.read_bytes()
    identities, tree, block = {}, [], {}
    reference, night, report = load_night(day, identities=identities)
    with merchant() as evaluate:
        items, total, pages = collect(evaluate, categories=tree, preview_ids=night[2], check_offers=True)
    result = compare_list(identities, night[2], reference[2], items, tree, categories=block)
    if result["complete"] and day >= "2026-12-13":
        result["snapshot"] = compare_snapshot(day, original, night, block, items, total)
    if HISTORY.read_bytes() != original:
        raise ValueError("检查期间日结发生变化")
    print(json.dumps(dict(night=report, pages=pages, products=total, variants=len(items), comparison=result)))
    if not result["complete"]:
        sys.exit(2)


def main():
    parser = ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--scan", action="store_true")
    mode.add_argument("--compare-night", metavar="YYYY-MM-DD")
    mode.add_argument("--batch", type=int, action="append", metavar="N")
    parser.add_argument("--previous", action="append", metavar="BATCH_NAME")
    parser.add_argument("--with-categories", action="store_true")
    parser.add_argument("--delivery", action="append", nargs=5, metavar=("RECEIPT", "EXPORT", "DAY", "START", "END"))
    args = parser.parse_args()
    if args.with_categories and not (args.batch and args.delivery):
        parser.error("附带分类要求可信交付和采集批次")
    if args.compare_night is not None:
        if args.delivery or args.previous:
            parser.error("日结对照不接受外部交付或缓存批次")
        return compare_night(args.compare_night)
    identities, active, tree, categories = {}, {}, [], {}
    rows = selected_rows(args.delivery, identities=identities if args.with_categories else None, active=active)
    batches = args.batch or []
    if len(set(batches)) != len(batches) or any(not 0 <= (n - 1) * 40 < len(rows) for n in batches):
        parser.error("批号须从 1 开始、在当前商品范围内且不可重复。")
    if args.previous and len(args.previous) != len(batches):
        parser.error("上一批缓存目录名必须与批号逐一对应。")
    keys = sorted(rows)
    selected_ids = {key for number in batches for key in keys[(number-1)*40:number*40]}
    with merchant() as evaluate:
        items, total, pages = collect(evaluate, categories=tree if args.with_categories else None,
                                      preview_ids=selected_ids if batches else rows)
    if args.with_categories:
        report = compare_list(identities, active, {}, items, tree, categories=categories)
        print(json.dumps(report))
        if not report["complete"]:
            sys.exit(2)
    reasons = Counter()
    linked = {key: links for key, row in rows.items()
              if key in items and (links := match(row, *items[key], reasons))}
    print(json.dumps(dict(pages=pages, products=total, variants=len(items), visible=len(rows),
                          nonStandard=sum(not rows[k]["code"] for k in linked),
                          absent=len(rows.keys() - items.keys()), matched=len(linked), skipped=reasons,
                          multi=sum(len(items[k][0]["specs"]) > 1 for k in linked),
                          positions=sum(map(len, linked.values())),
                          unique=len({u for links in linked.values() for u in links}))))
    failures = 0
    for index, number in enumerate(batches):
        start = (number - 1) * 40
        selected = {k: rows[k] for k in keys[start:start+40]}
        result = cache_batch(selected, linked, args.previous[index] if args.previous else None,
                             categories=categories if index == 0 else None)
        print(json.dumps({"number": number, **result}), flush=True)
        failures += result["failed"]
    if failures:
        sys.exit(2)


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        sys.exit("商品图序读取未完成，未发布。请检查代理、本店商品列表和本机输入：" + type(exc).__name__)

