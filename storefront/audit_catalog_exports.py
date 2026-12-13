"""Preflight two local Meituan exports; never publish or alter catalog data."""
from argparse import ArgumentParser
from collections import Counter
from dataclasses import dataclass, field
from datetime import date
from hashlib import file_digest
from html import escape
from pathlib import Path
import re
import warnings

from import_catalog import HEADERS, ROOT, clean, integer, load_workbook, positive_money


SHEET = "商品下载"
REPORT = ROOT / "outputs/customer_storefront_preview/catalog_export_preflight/report.md"
EXPORT_NAME = re.compile(r"([0-9]{4}-[0-9]{2}-[0-9]{2}) 美团导出商品库存情况\.xlsx")
SKU_ID = re.compile(r"[0-9]{6,24}")
ON, OFF, UNKNOWN = "售卖中", "已下架", "无法识别"
UNMARKED, FRESH, EXPIRED = "未标记", "未过期", "已过期"
CHANGED_FIELDS = {
    "货号": "code", "原价": "base", "折扣价": "discount", "库存": "stock",
    "售卖状态": "sale", "起购数": "minimum", "过期标志": "expiry",
}


@dataclass(frozen=True)
class Spec:
    line: int
    code: object
    base: object
    discount: object
    stock: object
    sale: object
    minimum: object
    expiry: object

    @property
    def sale_state(self):
        return self.sale if self.sale in (ON, OFF) else UNKNOWN

    @property
    def expiry_state(self):
        if not clean(self.expiry):
            return UNMARKED
        return self.expiry if self.expiry in (FRESH, EXPIRED) else UNKNOWN

    @property
    def stock_count(self):
        return integer(self.stock)


@dataclass
class Batch:
    name: str
    day: date | None = None
    dimension: str = "未声明"
    sha_before: str | None = None
    sha_after: str | None = None
    last_line: int = 0
    source_rows: int = 0
    specs: dict[str, Spec] = field(default_factory=dict)
    issues: list[str] = field(default_factory=list)
    comparable: bool = False


def scan_rows(batch, rows):
    """Consume the typed values through EOF, keeping the physical Excel row number."""
    rows = iter(rows)
    headers = [clean(value) for value in next(rows, ())]
    if any(headers.count(key) != 1 for key in HEADERS):
        batch.issues.append("第 1 行缺少必要表头或表头重复。")
        return
    cols = {key: headers.index(key) for key in HEADERS}
    required_width = max(cols.values()) + 1
    batch.last_line = 1
    structurally_valid = True
    for line, row in enumerate(rows, 2):
        batch.last_line = line
        sku_col = cols["sku_id"]
        sku = clean(row[sku_col]) if sku_col < len(row) else ""
        if line == 2 and sku.startswith("平台根据商品"):
            continue
        if not any(clean(value) for value in row):
            batch.issues.append(f"第 {line} 行整行无值，不能确认读取完整。")
            structurally_valid = False
            continue
        batch.source_rows += 1
        if len(row) < required_width:
            batch.issues.append(f"第 {line} 行缺少必要列的单元格。")
            structurally_valid = False
            continue
        if not SKU_ID.fullmatch(sku):
            batch.issues.append(f"第 {line} 行规格 ID 缺失或格式无效。")
            structurally_valid = False
            continue
        if sku in batch.specs:
            batch.issues.append(f"第 {line} 行重复规格 ID（首次见第 {batch.specs[sku].line} 行）。")
            structurally_valid = False
            continue
        if any(isinstance(row[col], str) and row[col].startswith("=") for col in cols.values()):
            batch.issues.append(f"第 {line} 行必要字段含公式，不能作为原始导出值。")
            structurally_valid = False
            continue
        spec = Spec(line, *(row[cols[key]] for key in (
            "店内码/货号", "价格", "折扣价", "库存", "售卖状态", "起购数", "是否过期",
        )))
        batch.specs[sku] = spec
        if spec.sale_state == UNKNOWN:
            batch.issues.append(f"第 {line} 行无法识别售卖状态：{raw(spec.sale)}。")
        if spec.expiry_state == UNKNOWN:
            batch.issues.append(f"第 {line} 行无法识别过期标志：{raw(spec.expiry)}。")
        if spec.stock_count is None:
            batch.issues.append(f"第 {line} 行库存缺失或无效，不能当作零库存。")
        if spec.sale_state == ON:
            if not clean(row[cols["商品名称"]]):
                batch.issues.append(f"第 {line} 行售卖中但缺商品名称。")
            if not integer(spec.minimum):
                batch.issues.append(f"第 {line} 行售卖中但起购数缺失或不是正整数，不能确认单买。")
            base, discount = positive_money(spec.base), positive_money(spec.discount)
            if base is None or (spec.discount != "无" and discount is None):
                batch.issues.append(f"第 {line} 行原价/折扣价缺失或无效，不能当作无折扣。")
            elif discount is not None and discount >= base:
                batch.issues.append(f"第 {line} 行数值折扣价不低于原价，待核对。")
    if not batch.specs:
        batch.issues.append("没有可识别的规格记录。")
    batch.comparable = structurally_valid and bool(batch.specs)


def read_export(path):
    """Read only 商品下载; hash the original bytes before and after the workbook read."""
    path = Path(path)
    batch = Batch(path.name)
    if re.match(r"^[\\/]{2}", str(path)):
        batch.issues.append("拒绝直接 UNC/设备路径；只允许已存在的本地导出。")
        return batch
    try:
        match = EXPORT_NAME.fullmatch(path.name)
        if not match:
            raise ValueError
        batch.day = date.fromisoformat(match[1])
    except ValueError:
        batch.issues.append("文件名不符合带合法日期的美团库存导出格式。")
        return batch
    try:
        with path.open("rb") as stream:
            batch.sha_before = file_digest(stream, "sha256").hexdigest()
            stream.seek(0)
            with warnings.catch_warnings():
                warnings.filterwarnings("ignore", message="Workbook contains no default style")
                workbook = load_workbook(stream, read_only=True, data_only=False)
            try:
                sheet = workbook[SHEET]
                declared_last_row = sheet.max_row
                if declared_last_row is not None and sheet.max_column is not None:
                    batch.dimension = sheet.calculate_dimension()
                # Both original exports declare A1:A1325 but in fact extend to P.
                sheet.reset_dimensions()
                scan_rows(batch, sheet.values)
                if batch.comparable and declared_last_row and batch.last_line < declared_last_row:
                    batch.issues.append(f"只读到第 {batch.last_line} 行，未达声明的第 {declared_last_row} 行。")
                    batch.comparable = False
            finally:
                workbook.close()
    except Exception as exc:
        # A reader/stream error may occur after valid-looking rows; never compare those partial rows.
        batch.issues.append(f"无法完整读取「{SHEET}」工作表（{type(exc).__name__}）。")
        batch.comparable = False
    if batch.sha_before is not None:
        try:
            with path.open("rb") as stream:
                batch.sha_after = file_digest(stream, "sha256").hexdigest()
        except OSError:
            pass
        if batch.sha_before != batch.sha_after:
            batch.issues.append("读取前后 SHA-256 不一致，或无法重新核对。")
            batch.comparable = False
    return batch


@dataclass
class Comparison:
    issues: list[str] = field(default_factory=list)
    ran: bool = False
    missing: set[str] = field(default_factory=set)
    candidates: set[str] = field(default_factory=set)
    shared: set[str] = field(default_factory=set)
    down: set[str] = field(default_factory=set)
    up: set[str] = field(default_factory=set)
    sold_out: set[str] = field(default_factory=set)
    restocked: set[str] = field(default_factory=set)
    changed: Counter = field(default_factory=Counter)
    changed_specs: int = 0


def compare_exports(old, new):
    result = Comparison()
    if old.day is None or new.day is None or old.day >= new.day:
        result.issues.append("日期顺序无效：必须先传旧批、再传日期严格较新的本批。")
    if not old.comparable or not new.comparable:
        result.issues.append("至少一批未证明本地读取完整和规格 ID 唯一，未运行规格对比。")
    if result.issues:
        return result
    result.ran = True
    result.missing = old.specs.keys() - new.specs.keys()
    result.candidates = new.specs.keys() - old.specs.keys()
    if result.missing:
        result.issues.append(
            f"本批未见 {len(result.missing)} 个旧规格；暂停整批并待平台佐证，不认下架或删除。"
        )
    result.shared = old.specs.keys() & new.specs.keys()
    for sku in result.shared:
        before, after = old.specs[sku], new.specs[sku]
        sale = before.sale_state, after.sale_state
        if sale == (ON, OFF):
            result.down.add(sku)
        elif sale == (OFF, ON):
            result.up.add(sku)
        elif sale == (ON, ON) and before.stock_count is not None and after.stock_count is not None:
            if before.stock_count > 0 and after.stock_count == 0:
                result.sold_out.add(sku)
            elif before.stock_count == 0 and after.stock_count > 0:
                result.restocked.add(sku)
        changed = [label for label, attr in CHANGED_FIELDS.items()
                   if getattr(before, attr) != getattr(after, attr)]
        result.changed.update(changed)
        result.changed_specs += bool(changed)
    return result


def raw(value):
    return repr(value) if value not in (None, "") else ("空单元格" if value is None else "空字符串")


def cell(value):
    return escape(str(value)).replace("|", "&#124;").replace("\r", "\\r").replace("\n", "\\n")


def render_report(old, new, result, sample_codes=()):
    blocked = bool(old.issues or new.issues or result.issues)
    lines = [
        "# 美团原始导出｜顾客找货离线预检", "",
        f"- 离线结构结论：**{'暂停本批' if blocked else '通过'}**。",
        "- 来源与公网发布：**未验证、不得据此发布**。只读取本机商品下载，不生成快照或写经营数据。",
        "- 日期取自文件名；完整遍历与旧规格覆盖只证明本地文件和两批之间的关系，不证明平台全集。", "",
        "## 两批读取与分类", "",
        "| 本地文件 | 声明范围 / 最后读取行 | 数据行 / 唯一有效规格 | 明确售卖中（正库存 / 零库存 / 未知） | 明确已下架 | 售卖未知 | 过期（未标记 / 明确未过期 / 明确已过期 / 未知） |",
        "|---|---|---:|---:|---:|---:|---:|",
    ]
    for batch in (old, new):
        specs = batch.specs.values()
        sale = Counter(spec.sale_state for spec in specs)
        expiry = Counter(spec.expiry_state for spec in specs)
        active_stock = Counter(
            "unknown" if spec.stock_count is None else "positive" if spec.stock_count > 0 else "zero"
            for spec in specs if spec.sale_state == ON
        )
        active = f"{sale[ON]}（{active_stock['positive']} / {active_stock['zero']} / {active_stock['unknown']}）"
        expires = " / ".join(str(expiry[key]) for key in (UNMARKED, FRESH, EXPIRED, UNKNOWN))
        lines.append(f"| {cell(batch.name)} | {batch.dimension} / {batch.last_line or '无'} | "
                     f"{batch.source_rows} / {len(specs)} | {active} | {sale[OFF]} | {sale[UNKNOWN]} | {expires} |")
    lines += ["", "数据行不含表头与导出说明；声明范围仅作元数据证据，读前已重置。"
              "售卖与过期为两条独立轴，库存为售卖中的细分；空白过期标志不是明确未过期。", ""]
    for batch in (old, new):
        lines.append(f"- {cell(batch.name)}：SHA-256 读前 `{batch.sha_before or '不可用'}`；"
                     f"读后 `{batch.sha_after or '不可用'}`。")
    lines += ["", "## 同规格对比", ""]
    if result.ran:
        lines += [
            f"- 共同规格：{len(result.shared)}；本批未见旧规格：{len(result.missing)}；"
            f"新规格候选：{len(result.candidates)}（无父商品 ID，不猜归属）。",
            f"- 明确售卖中 → 已下架：{len(result.down)}；已下架 → 售卖中：{len(result.up)}。"
            "本来就下架的行不算本批下架。",
            f"- 持续售卖中：正库存 → 零库存 {len(result.sold_out)}；零库存 → 正库存 {len(result.restocked)}。",
            f"- 所审字段原值变化覆盖 {result.changed_specs} 个共同规格（同规格可多列变化）："
            + "、".join(f"{key} {result.changed[key]}" for key in CHANGED_FIELDS) + "。月售不在本次预检口径。",
        ]
        row_sets = (
            ("未见旧规格的前批行", result.missing, old),
            ("新规格候选的本批行", result.candidates, new),
        )
        for label, keys, batch in row_sets:
            if keys:
                evidence = sorted((batch.specs[sku] for sku in keys), key=lambda spec: spec.line)
                preview = "、".join(f"{spec.line}（{cell(raw(spec.sale))}）" for spec in evidence[:10])
                lines.append(f"- {label}（{cell(batch.name)}；最多 10 条）：{preview}。")
        sample_codes = {clean(code).upper() for code in sample_codes if clean(code)}
        selected = {sku for sku, spec in old.specs.items() if clean(spec.code).upper() in sample_codes}
        selected |= {sku for sku, spec in new.specs.items() if clean(spec.code).upper() in sample_codes}
        # Order raw evidence by the old line; join exclusively by ID, never by the displayed code.
        sample_pairs = sorted(((old.specs[sku], new.specs[sku]) for sku in selected & result.shared),
                              key=lambda pair: pair[0].line)
        if sample_pairs:
            lines += ["", "指定货号只用来挑样，本表按同一规格 ID 配对且不输出 ID。"
                      "下列金额仅为导出原值，不代表当前单买实付。", "",
                      "| 前批 → 本批行（同规格） | 货号 | 售卖状态 | 库存 | 原价 | 折扣价 | 过期标志 |",
                      "|---|---|---|---|---:|---|---|"]
            for before, after in sample_pairs[:12]:
                values = []
                for attr in ("code", "sale", "stock", "base", "discount", "expiry"):
                    a, b = (cell(raw(getattr(spec, attr))) for spec in (before, after))
                    values.append(f"{a} → {b}")
                lines.append(f"| {before.line} → {after.line} | " + " | ".join(values) + " |")
    else:
        lines.append("未运行；所有转换、新增和缺席计数均不可判定，不作零处理。")
    lines += ["", "## 报停与发布缺口", ""]
    issues = [(batch.name, batch.issues) for batch in (old, new)] + [("两批对比", result.issues)]
    if blocked:
        for label, entries in issues:
            if entries:
                lines.append(f"- {cell(label)}：{len(entries)} 项；最多列 10 条。")
                lines.extend(f"  - {cell(entry)}" for entry in entries[:10])
    else:
        lines.append("- 未发现本轮离线报停项。此结果不授权任何发布。")
    lines += [
        "- 另需核对来源：当夜成功导出凭证、正确门店与全量筛选范围、文件时间/交付完成及新鲜度；"
        "真实失败保留上一有效版、告警与回滚须另验。缺席不采信为下架。",
        "- 另需核对公网门槛：对客字段白名单、图源权限和价格适用条件、接入商/备案/HTTPS、"
        "受控环境和手机扫码验证及明确发布确认；本次均未执行。",
        "",
    ]
    return "\n".join(lines)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    parser.add_argument("--sample-code", action="append", default=[], help="选看同规格对照，可重复；不作为身份键")
    parser.add_argument("--dry-run", action="store_true", help="只打印报告，不写主报告")
    args = parser.parse_args()
    old, new = read_export(args.old), read_export(args.new)
    result = compare_exports(old, new)
    report = render_report(old, new, result, args.sample_code)
    blocked = bool(old.issues or new.issues or result.issues)
    if args.dry_run:
        print(report, end="")
    else:
        if REPORT.resolve() != REPORT or (REPORT.exists() and REPORT.stat().st_nlink != 1):
            parser.error("报告路径存在重定向或硬链接；未写报告。")
        REPORT.parent.mkdir(parents=True, exist_ok=True)
        REPORT.write_text(report, encoding="utf-8", newline="\n")
        print(f"{'暂停本批' if blocked else '离线结构通过（不是发布批准）'}：{REPORT.relative_to(ROOT)}")
    return 1 if blocked else 0


if __name__ == "__main__":
    raise SystemExit(main())
