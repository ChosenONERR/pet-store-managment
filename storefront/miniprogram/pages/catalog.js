const { show } = require("../basket");
const { photo, thumbnails } = require("../source");
Page({
  data: { categories: [], category: "", q: "", items: [], next: null, detail: null },
  async onShow() {
    const app = getApp(), route = app.route;
    app.route = null;
    app.syncPage(this, "pages/catalog");
    if (!route && this.data.items.length && !app.source.store) return;
    clearTimeout(this.timer);
    this.close();
    this.setData({ local: app.source.local, q: route?.q || "", category: route?.category || "" });
    const loading = this.load(0);
    if (route?.id) await this.open({ currentTarget: { dataset: route } });
    await loading;
  },
  async load(offset) {
    const run = this.run = (this.run || 0) + 1;
    const { category, q } = this.data;
    this.setData({ loading: true, error: false, ...(offset ? {} : { items: [], next: null }) });
    try {
      const page = await getApp().source.list({ category, q, offset });
      if (this.run !== run) return;
      if (offset && this.revision !== page.revision) return this.load(0);
      this.revision = page.revision;
      const changes = { categories: page.categories, next: page.nextOffset, loading: false, day: page.batch || "" };
      page.items.forEach((row, index) => { changes["items[" + (offset + index) + "]"] = show(row); });
      this.setData(changes);
      if (this.data.local) thumbnails(this, "items", page.items, offset);
    } catch {
      if (this.run === run) this.setData({ loading: false, error: true });
    }
  },
  retry() { return this.load(this.data.next || 0); },
  onReachBottom() {
    if (!this.data.loading && !this.data.error && this.data.next !== null) return this.load(this.data.next);
  },
  category(e) {
    clearTimeout(this.timer);
    this.setData({ category: e.currentTarget.dataset.category, q: "" });
    wx.pageScrollTo({ scrollTop: 0, duration: 0 });
    return this.load(0);
  },
  search(e) {
    clearTimeout(this.timer);
    this.setData({ category: "", q: e.detail.value });
    return this.load(0);
  },
  typing(e) {
    clearTimeout(this.timer);
    this.run = (this.run || 0) + 1;
    this.setData({ q: e.detail.value, loading: true });
    const value = e.detail.value;
    this.timer = setTimeout(() => this.search({ detail: { value } }), 240);
  },
  async open(e) {
    const id = e.currentTarget.dataset.id;
    const request = this.pending = { id };
    getApp().overlay(true);
    this.setData({ detail: null, opening: true });
    try {
      const p = await getApp().source.detail(id);
      if (this.pending !== request) return;
      if (!p) return wx.showToast({ title: "商品已下架", icon: "none" });
      this.setData({ detail: { gallery: [], variants: [], ...show(p), images: [] }, picture: 0 });
      if (getApp().source.local) {
        // Mount the swiper once with stable slots. Fast downloads cannot
        // displace the cover or reset the current slide during a gesture.
        Promise.all(p.gallery.map(photo)).then(paths => {
          if (this.pending !== request) return;
          this.setData({ "detail.images": paths.filter(Boolean) });
        });
      }
    } catch {
      if (this.pending === request) wx.showToast({ title: "详情未加载，请重试", icon: "none" });
    } finally {
      if (this.pending === request) {
        this.setData({ opening: false });
        if (!this.data.detail) getApp().overlay(false);
      }
    }
  },
  zoom(e) {
    const urls = this.data.detail.images;
    wx.previewImage({ urls, current: e.currentTarget.dataset.url });
  },
  stopScroll() {},
  close() {
    this.pending = null;
    getApp().overlay(false);
    this.setData({ detail: null, opening: false });
  },
  onHide() {
    clearTimeout(this.timer);
    if (this.data.loading) {
      this.run++;
      this.setData({ loading: false, items: [] });
    }
    this.close();
  },
  onUnload() { clearTimeout(this.timer); this.pending = null; this.run++; },
  async add(e) {
    const { id, by = 1 } = e.currentTarget.dataset;
    const app = getApp();
    await app.change(id, Number(by));
    this.setData({ quantities: { ...app.lines } });
  },
  wish() {
    getApp().wanted = this.data.q;
    wx.switchTab({ url: "/pages/wish" });
  }
});
