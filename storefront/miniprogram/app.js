const { selectSource, idPattern } = require("./source");
const { show } = require("./basket");
App({
  route: null,
  lines: {},
  wishes: [],
  onLaunch(options) {
    this.source = selectSource(options?.query);
    this.key = this.source.local ? "petstar:local:cart:v1" : "petstar:trial:cart:v1";
    this.lines = {};
    try {
      const rows = wx.getStorageSync(this.key) || {};
      for (const id of Object.keys(rows).slice(0, 100)) {
        const n = rows[id];
        if (idPattern.test(id) && Number.isSafeInteger(n) && n > 0 && n <= 9999) this.lines[id] = n;
      }
    } catch { wx.showToast({ title: "购物车仅本次保留", icon: "none" }); }
  },
  async change(id, by, minimum = 1) {
    if (!idPattern.test(id) || ![1, -1].includes(by)) return;
    let n, unit = "件";
    if (by > 0) {
      let p;
      try { p = await this.source.detail(id); }
      catch { return wx.showToast({ title: "核价失败，请重试", icon: "none" }); }
      const note = p ? show(p).note : "商品已下架";
      if (note) return wx.showToast({ title: note, icon: "none" });
      if (p.stripsPerBox) unit = "条";
      n = Math.max((this.lines[id] || 0) + 1, p.minimum ?? 1);
      if (n > Math.min(p.quantity, 9999))
        return wx.showToast({ title: "已达库存上限", icon: "none" });
      if (!this.lines[id] && Object.keys(this.lines).length >= 100)
        return wx.showToast({ title: "购物车已满", icon: "none" });
    } else n = (this.lines[id] || 0) <= minimum ? 0 : this.lines[id] - 1;
    if (n > 0) this.lines[id] = n;
    else delete this.lines[id];
    try { wx.setStorageSync(this.key, this.lines); }
    catch { return wx.showToast({ title: "仅本次保留", icon: "none" }); }
    if (by > 0) wx.showToast({ title: "购物车已有" + n + unit, icon: "success" });
  },
  browse(route) {
    this.route = route;
    wx.switchTab({ url: "/pages/catalog" });
  }
});
