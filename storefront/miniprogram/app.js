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
  async change(id, by) {
    if (!idPattern.test(id) || ![1, -1].includes(by)) return;
    if (by > 0) {
      let p;
      try { p = await this.source.detail(id); }
      catch { return wx.showToast({ title: "核价失败，请重试", icon: "none" }); }
      const note = p ? show(p).note : "商品已下架";
      if (note) return wx.showToast({ title: note, icon: "none" });
      if ((this.lines[id] || 0) >= Math.min(p.quantity, 9999))
        return wx.showToast({ title: "已达库存上限", icon: "none" });
      if (!this.lines[id] && Object.keys(this.lines).length >= 100)
        return wx.showToast({ title: "购物车已满", icon: "none" });
    }
    const n = (this.lines[id] || 0) + by;
    if (n > 0) this.lines[id] = n;
    else delete this.lines[id];
    try { wx.setStorageSync(this.key, this.lines); }
    catch { return wx.showToast({ title: "仅本次保留", icon: "none" }); }
    if (by > 0) wx.showToast({ title: "已加入购物车", icon: "success" });
  },
  browse(route) {
    this.route = route;
    wx.switchTab({ url: "/pages/catalog" });
  }
});
