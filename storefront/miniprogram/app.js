const { selectSource, idPattern } = require("./source");
const { show } = require("./basket");
App({
  docks: new Set(),
  activeTab: "pages/home",
  sheetOpen: false,
  route: null,
  lines: {},
  onLaunch(options) {
    this.useSource(selectSource(options?.query));
    wx.onNetworkStatusChange?.(({ isConnected }) => {
      if (isConnected) this.refreshCart?.();
    });
  },
  useSource(source) {
    this.refreshCart = null;
    this.source = source;
    this.route = null;
    this.key = this.source.local ? "petstar:local:cart:v1" : "petstar:trial:cart:v1";
    this.lines = {};
    this.snapshots = {};
    this.unchecked = new Set();
    this.busy = new Set();
    this.keywords = [];
    try {
      const saved = wx.getStorageSync(this.key+":search");
      if (Array.isArray(saved)) this.keywords = saved.filter(word => typeof word==="string" && word.length && word.length<=100);
    } catch { /* search history is optional */ }
    try {
      const rows = wx.getStorageSync(this.key) || {};
      for (const id of Object.keys(rows).slice(0, 100)) {
        const n = rows[id];
        if (idPattern.test(id) && Number.isSafeInteger(n) && n > 0 && n <= 9999) this.lines[id] = n;
      }
      const omitted = wx.getStorageSync(this.key + ":unchecked");
      if (Array.isArray(omitted)) this.unchecked = new Set(omitted.filter(id => this.lines[id]));
      const cache = wx.getStorageSync(this.key + ":display") || {};
      for (const id of Object.keys(this.lines)) {
        const item = cache[id];
        if (item?.id !== id || typeof item.name !== "string") continue;
        if (![item.discountPrice, item.originalPrice].every(p => p == null || Number.isFinite(p) && p > 0)) continue;
        if (item.photo && !/^(?:wxfile:\/\/|https?:\/\/tmp\/)/.test(item.photo)) item.photo = "";
        this.snapshots[id] = item;
      }
    } catch { wx.showToast({ title: "购物车仅本次保留", icon: "none" }); }
  },
  searchTags(value = "") {
    const word = value.trim().slice(0,100);
    if (word && word !== this.keywords[0]) {
      this.keywords = [word,...this.keywords.filter(w=>w!==word)];
      try { wx.setStorageSync(this.key+":search", this.keywords); } catch { /* keep this session */ }
    }
    // Only send a visible prefix to the view. Even single-character pills occupy 50rpx or more.
    return [...new Set([...this.keywords.slice(0,16),"猫粮","狗粮","窝","笼子","猫砂","猫条","罐头","尿垫","冻干"])];
  },
  syncPage(page, route) {
    page.updateHeader();
    this.activeTab = route;
    this.sheetOpen = !!(page.data.detail || page.data.opening || page.data.contactOpen);
    this.badge();
    page.setData({ quantities: { ...this.lines } });
  },
  overlay(open) {
    this.sheetOpen = open;
    this.badge();
  },
  badge() {
    const n = Object.values(this.lines).reduce((a,b) => a + b, 0);
    const state = { selected: this.activeTab, sheetOpen: this.sheetOpen,
      badge: n > 99 ? "99+" : n ? String(n) : "" };
    this.docks.forEach(dock => dock.setData(state));
  },
  select(ids, checked) {
    for (const id of ids) {
      if (checked) this.unchecked.delete(id);
      else if (this.lines[id]) this.unchecked.add(id);
    }
    try { wx.setStorageSync(this.key + ":unchecked", [...this.unchecked]); }
    catch { wx.showToast({ title: "勾选状态仅本次保留", icon: "none" }); }
  },
  remember(p, qty) {
    const { id, name, spec, code, minimum, stripsPerBox, originalPrice, discountPrice, icon } = p;
    const validQty = !show(p).note && qty >= (minimum || 1) && qty <= (p.quantity ?? (p.stockOnly ? 9999 : 0)) ? qty : 0;
    this.snapshots[id] = { id, name, spec, code, shelf:p.shelf, minimum, stripsPerBox, icon, originalPrice, discountPrice,
      validQty, checked: Date.now(), photo: this.snapshots[id]?.photo || "" };
  },
  saveDisplay() {
    try { wx.setStorageSync(this.key + ":display", this.snapshots); }
    catch { wx.showToast({ title: "暂时无法保存离线信息", icon: "none" }); }
  },
  async change(id, by, minimum) {
    if (this.busy.has(id)) return;
    const busy = this.busy;
    busy.add(id);
    try { await this.updateLine(id, by, minimum || this.snapshots[id]?.minimum || 1); }
    finally { busy.delete(id); }
  },
  async updateLine(id, by, minimum) {
    if (!idPattern.test(id) || ![1, -1].includes(by)) return;
    let p;
    const generation = this.busy;
    if (by > 0) {
      const source = this.source;
      try { p = source.peek?.(id) || await source.detail(id); }
      catch { return wx.showToast({ title: "核价失败，请重试", icon: "none" }); }
      if (source !== this.source || generation !== this.busy) return;
    }
    this.applyLine(id, by, minimum, p, false);
  },
  clearCart() {
    this.busy = new Set();
    this.lines = {};
    this.snapshots = {};
    this.unchecked.clear();
    this.badge();
    try {
      wx.setStorageSync(this.key, {});
      wx.setStorageSync(this.key+":unchecked", []);
      wx.setStorageSync(this.key+":display", {});
    } catch { wx.showToast({ title:"清空仅本次生效", icon:"none" }); }
  },
  applyLine(id, by, minimum, p, quiet) {
    if (!idPattern.test(id) || ![1, -1].includes(by) || (p && p.id !== id)) return;
    let n, unit = "件";
    if (by > 0) {
      const note = p ? show(p).note : "商品已下架";
      if (note) return wx.showToast({ title: note, icon: "none" });
      if (p.stripsPerBox) unit = "条";
      n = Math.max((this.lines[id] || 0) + 1, p.minimum ?? 1);
      if (n > Math.min(p.quantity ?? (p.stockOnly ? 9999 : 0), 9999))
        return wx.showToast({ title: "库存不足，无法继续添加", icon: "none" });
      if (!this.lines[id] && Object.keys(this.lines).length >= 100)
        return wx.showToast({ title: "购物车已满", icon: "none" });
      this.remember(p, n);
    } else n = (this.lines[id] || 0) <= minimum ? 0 : this.lines[id] - 1;
    if (!n && this.unchecked.has(id)) this.select([id], true);
    if (n > 0) this.lines[id] = n;
    else { delete this.lines[id]; delete this.snapshots[id]; }
    this.badge();
    this.saveDisplay();
    try { wx.setStorageSync(this.key, this.lines); }
    catch { return wx.showToast({ title: "仅本次保留", icon: "none" }); }
    if (quiet) return;
    if (by > 0) wx.showToast({ title: "购物车已有" + n + unit, icon: "success" });
    this.refreshCart?.();
  },
  browse(route) {
    this.route = route;
    wx.switchTab({ url: "/pages/catalog" });
  }
});
