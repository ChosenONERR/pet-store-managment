// 12 月 7 日凌晨导出的 10 条开工样本。只保留找货所需字段。
(function () {
  "use strict";
  // BEGIN LOCAL SAMPLES
  const sampleProducts = [
    { id: "51180542096", code: "1095", name: "艾尔全价牛肉鲑鱼猫粮", brand: "艾尔", category: "猫粮", spec: "牛肉鲑鱼 500g", shelf: 1, inStock: true, price: 7.50, priceKind: "snapshot" },
    { id: "51192927197", code: "1010", name: "鲜朗烘焙犬粮 禽肉配方", brand: "鲜朗", category: "狗粮", spec: "全阶段 2kg", shelf: 1, inStock: true, price: 115.06, priceKind: "snapshot" },
    { id: "51186993285", code: "2034", name: "狩猎密码猫条", brand: "狩猎密码", category: "猫零食", spec: "随机口味 15g／1条", shelf: 2, inStock: true, price: 1, priceKind: "regular" },
    { id: "51185331395", code: "2099", name: "冒险与它 宠物狗条", brand: "冒险与它", category: "狗零食", spec: "随机口味 18g／1支", shelf: 2, inStock: true, price: 0.76, priceKind: "snapshot" },
    { id: "52834971444", code: "2099", name: "冒险与它 宠物狗条", brand: "冒险与它", category: "狗零食", spec: "10条起购规格", shelf: 2, inStock: true, price: null, singleAlternativeId: "51185331395" },
    { id: "51185971725", code: "5023", name: "宠物尿垫 M码", brand: "", category: "用品", spec: "60 × 45 cm／50片起购", shelf: 5, inStock: true, price: null, priceNote: "导出只有 50 片起购档；找货页的一片价或一包价待店主核实。" },
    { id: "51187300813", code: "1054", name: "妮可露原味奶香猫砂", brand: "妮可露", category: "猫砂", spec: "原味奶香 2.5kg", shelf: 1, inStock: true, price: 11.90, priceKind: "snapshot", aliases: "Nikor 可冲厕所 6L" },
    { id: "51181657299", code: "4157", name: "里兜宠物除臭喷雾", brand: "里兜", category: "用品", spec: "150ml／瓶", shelf: 4, inStock: true, price: 11.85, priceKind: "snapshot", aliases: "LORDE 除臭剂" },
    { id: "51188086565", code: null, name: "鲜朗主食猫罐", brand: "鲜朗", category: "猫粮", spec: "鸡肉味 100g／单罐", shelf: null, inStock: false, price: 12.78, priceKind: "snapshot", aliases: "猫罐头 湿粮" },
    { id: "51192127305", code: "4020", name: "普安特化毛球片", brand: "普安特", category: "营养", spec: "200片／瓶", shelf: 4, inStock: true, price: 23.40, priceKind: "snapshot" },
  ];
  // END LOCAL SAMPLES
  const snapshot = globalThis.StorefrontSnapshot;
  const products = snapshot?.products ?? sampleProducts;
  const groups = new Map();
  for (const product of products) {
    if (!product.groupId) continue;
    if (!groups.has(product.groupId)) groups.set(product.groupId, []);
    groups.get(product.groupId).push(product);
  }
  for (const members of groups.values()) {
    members.sort((a, b) => (a.minimum ?? Infinity) - (b.minimum ?? Infinity)
      || Number(b.inStock === true) - Number(a.inStock === true) || a.id.localeCompare(b.id));
  }
  const variantsFor = p => groups.get(p.groupId) ?? [p];
  const categories = ["全部", "猫粮", "狗粮", "零食", "猫砂", "用品", "营养", "其他"];
  const categoryTerms = new Set([...categories.slice(1), "猫零食", "狗零食"]);
  const categoriesFor = p => p.category.endsWith("零食") ? [p.category, "零食"] : [p.category];
  const normalize = value => String(value ?? "").normalize("NFKC").toLowerCase()
    .replace(/(\d)\s*(公斤|千克|kg)(?![a-z])/gu, "$1kg")
    .replace(/(\d)\s*(克|g)(?![a-z])/gu, "$1g")
    .replace(/([1-6])\s*号\s*(?:货\s*)?架/gu, "$1号架").trim();
  const compact = s => normalize(s).replace(/\s+/gu, "");

  function score(p, term) {
    if (/^(?:kw)?\d{4}$/u.test(term)) return p.code === term.replace(/^kw/u, "") ? 100 : 0;
    const shelf = /^([1-6])号架$/u.exec(term);
    if (shelf) return p.shelf === Number(shelf[1]) ? 40 : 0;
    if (categoryTerms.has(term)) return categoriesFor(p).includes(term) ? 50 : 0;
    if (compact(p.brand) === term) return 50;
    if (compact(p.name) === term) return 60;
    if (compact(p.name).includes(term)) return 30;
    if (compact(p.spec).includes(term) || compact(p.aliases).includes(term)) return 15;
    if (p.code?.includes(term) && /^\d+$/u.test(term)) return 10;
    return 0;
  }
  function searchProducts(query = "", category = "全部", inStockOnly = false) {
    const normalized = normalize(query);
    const q = compact(normalized);
    const terms = /^(?:kw)?\d{4}$/u.test(q) || /^[1-6]号架$/u.test(q) ? [q] : normalized.split(/\s+/u).filter(Boolean);
    return products.flatMap((p, index) => {
      // The reviewed product group appears once. All of its individual variants remain searchable.
      const variants = variantsFor(p);
      if (p.singleAlternativeId || variants[0] !== p) return [];
      const matches = variants.flatMap(item => {
        if ((inStockOnly && !item.inStock) || (category !== "全部" && !categoriesFor(item).includes(category))) return [];
        const hits = terms.map(term => score(item, term));
        return hits.includes(0) ? [] : [{ item, rank: hits.reduce((a, b) => a + b, 0) }];
      }).sort((a, b) => b.rank - a.rank);
      if (!matches.length) return [];
      const { item, rank } = matches[0];
      const result = item === p ? p : { ...p, matchedVariantId: item.id };
      return [{ p: result, index, rank }];
    }).sort((a, b) => b.rank - a.rank || stockRank(b.p) - stockRank(a.p) || a.index - b.index).map(x => x.p);
  }
  const stockRank = p => Math.max(...variantsFor(p).map(item => item.inStock === true ? 2 : item.inStock === false ? 1 : 0));
  const api = { products, categories, searchProducts, variantsFor, snapshotDate: snapshot?.date ?? null };
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.StorefrontCatalog = api;
}());
