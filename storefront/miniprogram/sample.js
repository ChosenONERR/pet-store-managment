// Synthetic foreground fixture, shared with the loopback trial only.
const samples = [
  ["猫咪主粮", "鲜鸡肉全价猫粮", "500g", 24, 19.9, 6, "🐈"],
  ["猫咪主粮", "鲜鸡肉全价猫粮", "1.5kg", 60, 49, 3, "🐈"],
  ["狗狗主粮", "幼犬牛肉双拼粮", "1kg", 36, null, 7, "🐕"],
  ["猫咪零食", "金枪鱼慕斯猫条", "15g", 2, 1.5, 12, "🐟"],
  ["猫砂猫砂盆用品", "原味豆腐猫砂", "2kg", 18, 9.9, 4, "🌱"],
  ["猫咪玩具", "毛绒小萌球", "10 个装", 8, null, 0, "🧶"],
  ["狗狗零食", "香烤鸡肉脆片", "60g", null, null, 5, "🍗"],
  ["狗狗零食", "清新洁齿棒", "90g", 12, 9.8, 10, "🦴"],
  ["清洁除臭", "宠物清洁湿巾", "20 片", 8, null, 3, "🫧"],
  ["洗护美容", "宠物洗护泡沫", "120ml", 32, null, 4, "🛁"]
];
const products = samples.map(([category, name, spec, originalPrice, discountPrice, quantity, icon], index) => ({
  id: "p-" + String(index + 1).padStart(39, "0"), code: String(9001 + index), category,
  name, spec, originalPrice, discountPrice, quantity, icon, shelf: [1,1,1,1,6,3,2,2,4,null][index], inStock: quantity > 0, thumb: null
}));
// Explicit fixture membership only, never infer variants from a name or shelf code.
const catFood = [products[0], products[1]];
const variants = catFood.map(({ id, spec }) => ({ id, spec }));
for (const item of catFood) Object.assign(item, { variantCount: variants.length, variants });
const categories = [...new Set(products.map(p => p.category))];
function find(id) { return products.find(p => p.id === id); }
function list({ q = "", category = "", offset = 0, mode } = {}) {
  const term = q.trim().toLowerCase().replace(/^kw(?=\d{4}$)/, "");
  const hits = products.filter(p => (!category || p.category === category)
    && [p.name, p.code, p.category, p.spec].some(value => value.toLowerCase().includes(term))
    && (mode !== "hot" || (p.inStock && p.originalPrice)));
  return { items: hits.slice(offset, offset + 5), total: hits.length, categories,
    nextOffset: offset + 5 < hits.length ? offset + 5 : null };
}
module.exports = { find, list, categories };
