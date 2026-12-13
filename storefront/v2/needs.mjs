const options = (selection, allowed) => Array.isArray(selection)
  && new Set(selection).size === selection.length && selection.every(value => allowed.includes(value));

export function acceptNeed(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || Object.keys(raw).length !== 7) return null;
  const { id, kind, pets, goods, brand, wish, priority } = raw;
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)
    || !["quick", "survey"].includes(kind)
    || typeof brand !== "string" || brand.length > 120 || typeof wish !== "string" || wish.length > 200
    || !options(pets, ["猫", "狗", "小宠", "其他"])
    || !options(goods, ["零食", "猫砂", "玩具", "营养品", "清洁用品", "其他"])
    || !["", "价格", "品质", "配送速度", "商品丰富度"].includes(priority)) return null;
  const extra = pets.length || goods.length || brand.trim() || priority;
  if (!(extra || wish.trim()) || (kind === "quick" && extra)) return null;
  return { id, kind, pets: pets.sort(), goods: goods.sort(), brand: brand.trim(), wish: wish.trim(), priority };
}

// Only the process owner can call this; never log or expose free text to the browser.
export function summarizeNeeds(answers) {
  const rows = Array.from(answers.values(), value => JSON.parse(value));
  const tally = field => {
    const counts = new Map();
    for (const row of rows) {
      for (const value of [row[field]].flat().filter(Boolean))
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
  };
  return { total: rows.length, sources: tally("kind"), pets: tally("pets"), goods: tally("goods"),
    priority: tally("priority"), wishes: rows.filter(r => r.wish).length, brands: rows.filter(r => r.brand).length };
}
