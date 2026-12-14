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
  syncPage(page, route) {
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
    const validQty = !show(p).note && qty >= (minimum || 1) && qty <= p.quantity ? qty : 0;
    this.snapshots[id] = { id, name, spec, code, minimum, stripsPerBox, icon, originalPrice, discountPrice,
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
    let n, unit = "件";
    if (by > 0) {
      let p;
      const source = this.source;
      try { p = await source.detail(id); }
      catch { return wx.showToast({ title: "核价失败，请重试", icon: "none" }); }
      if (source !== this.source) return;
      const note = p ? show(p).note : "商品已下架";
      if (note) return wx.showToast({ title: note, icon: "none" });
      if (p.stripsPerBox) unit = "条";
      n = Math.max((this.lines[id] || 0) + 1, p.minimum ?? 1);
      if (n > Math.min(p.quantity, 9999))
        return wx.showToast({ title: "已达库存上限", icon: "none" });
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
    if (by > 0) wx.showToast({ title: "购物车已有" + n + unit, icon: "success" });
    this.refreshCart?.();
  },
  browse(route) {
    this.route = route;
    wx.switchTab({ url: "/pages/catalog" });
  }
});
