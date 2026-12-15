const { show } = require("../basket");
const { thumbnails, demo, selectSource } = require("../source");
const contact = require("../contact");
const store = {
  name: "宠速星宠物用品店",
  address: "东莞市常平镇环常南路322号绿地商业广场4栋114室",
  longitude: 114.019898, latitude: 22.946452, scale: 18
};
const banners = [
  { key: "snack", name: "零食时间", options: ["猫咪零食", "狗狗零食"] },
  { key: "food", name: "猫狗主粮", options: ["猫咪主粮", "狗狗主粮"] },
  { key: "care", name: "清洁护理", options: ["清洁除臭", "洗护美容"] }
];

function connectionError(err, phone, team) {
  if (team) {
    if (err?.statusCode === 403) return "当前微信尚未获准读取商品，请联系店主。";
    if (err?.statusCode === 401) return "微信登录已失效，请重新连接。";
    return "暂时连不上商品库，请稍后重试。";
  }
  if (!phone) return "未连接本机商城";
  const msg = err?.errMsg || "";
  if (err?.statusCode === 403) return "内测入口拒绝访问，请确认正在使用新版预览码。";
  if (err?.statusCode) return "商品服务响应异常，请稍后重试。";
  if (/domain|https|url not|不合法|合法域名/i.test(msg)) return "微信限制了内测地址，请在右上角菜单打开调试。";
  if (/timeout|timed out|refused|unreachable/i.test(msg))
    return "连接超时。请与电脑使用同一 Wi-Fi，检查 VPN 或内测时限。";
  if (err instanceof Error && !msg) return "未能核对商品版本，请重新扫码。";
  return "未连上内测商品库。请使用测试 Wi-Fi，并在右上角菜单打开调试。";
}
Page({
  copyWechat: contact.copyWechat,
  dial: contact.dial,
  data: { addressText: store.address, hasContact: contact.available, banners, hot: [], categories: [], day: "" },
  onShow() {
    const app = getApp();
    app.syncPage(this, "pages/home");
    if (app.source.store && this.lastLoaded && Date.now()-this.lastLoaded > 60000) return this.onLoad();
  },
  async onLoad() {
    if (this.data.loading) return;
    const { source } = getApp();
    const phone = !!source.phone;
    this.lastLoaded = Date.now();
    this.setData({ local: source.local, phone, canReconnect: !source.local && !!selectSource().phone,
      loading: true, error: "", end: false, day: "", hot: [], categories: [] });
    this.seen = new Set();
    this.cursor = { mode: "hot", offset: 0 };
    return this.more();
  },
  onReachBottom() {
    if (this.cursor && !this.data.loading && !this.data.error && !this.data.moreError) return this.more();
  },
  async more() {
    if (!this.cursor || this.inFlight) return;
    this.inFlight = true;
    const { source } = getApp(), phone = !!source.phone;
    this.setData({ loading: true, moreError: false });
    try {
      let added = 0;
      while (this.cursor && added < 10) {
        const { mode, offset } = this.cursor;
        const result = await source.list({ mode, offset });
        if (source !== getApp().source) return;
        if (this.data.day && (result.batch !== this.data.day || this.revision !== result.revision)) {
          this.setData({ error: "商品已更新，请重新连接。", hot: [], categories: [] });
          this.cursor = null;
          return;
        }
        this.revision = result.revision;
        const items = result.items.filter(row => {
          if (this.seen.has(row.id) || show(row).note) return false;
          this.seen.add(row.id);
          return true;
        });
        const start = this.data.hot.length;
        const changes = { day: result.batch || "", categories: result.categories.slice(0, 8) };
        items.forEach((row, i) => { changes["hot[" + (start + i) + "]"] = show(row); });
        this.setData(changes);
        if (source.local) thumbnails(this, "hot", items, start);
        added += items.length;
        this.cursor = result.nextOffset != null ? { mode, offset: result.nextOffset }
          : mode === "hot" ? { mode: "", offset: 0 } : null;
      }
      this.setData({ end: !this.cursor });
    } catch (err) {
      if (this.data.hot.length) return this.setData({ moreError: true });
      this.setData({ loading: false, error: source.store ? "商品暂时无法更新，请稍后重试。" : connectionError(err, phone, source.team),
        canDebug: phone && !source.store && !source.team && !err?.statusCode && typeof wx.setEnableDebug === "function" &&
          !wx.getAppBaseInfo?.().enableDebug });
    } finally {
      this.inFlight = false;
      this.setData({ loading: false });
    }
  },
  async add(e) {
    const { id, by = 1 } = e.currentTarget.dataset;
    const app = getApp();
    await app.change(id, Number(by));
    this.setData({ quantities: { ...app.lines } });
  },
  address() {
    wx.setClipboardData({ data: store.address });
  },
  navigate() {
    const fallback = () => wx.showModal({
      title: "暂时无法打开地图", content: store.address, confirmText: "复制地址",
      success: ({ confirm }) => { if (confirm) this.address(); }
    });
    if (!wx.openLocation) return fallback();
    wx.openLocation({ ...store, fail: err => {
      if (!/cancel/i.test(err?.errMsg || "")) fallback();
    } });
  },
  debug() {
    if (!this.data.canDebug) return;
    wx.setEnableDebug({ enableDebug: true, success: () => this.onLoad(),
      fail: () => this.setData({ error: "请点右上角「···」打开调试，再重新连接。" }) });
  },
  showDemo() {
    getApp().useSource(demo);
    wx.reLaunch({ url: "/pages/home" });
  },
  reconnect() {
    getApp().useSource(selectSource());
    wx.reLaunch({ url: "/pages/home" });
  },
  campaign(e) {
    const banner = banners[e.currentTarget.dataset.index];
    if (!banner) return;
    if (this.data.error) return this.onLoad();
    const itemList = banner.options;
    wx.showActionSheet({ itemList, success: ({ tapIndex }) => getApp().browse({ category: itemList[tapIndex] }) });
  },
  search(e) { getApp().browse({ q: e.detail.value }); },
  enter(e) { getApp().browse(e.currentTarget.dataset); },
  wish() { wx.switchTab({ url: "/pages/wish" }); }
});
