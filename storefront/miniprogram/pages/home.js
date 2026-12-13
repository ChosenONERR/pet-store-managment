const { show } = require("../basket");
const { photo, thumbnails } = require("../source");
Page({
  data: { hot: [], categories: [], day: "" },
  async onLoad() {
    const { source } = getApp();
    this.setData({ local: source.local, loading: true, error: false });
    if (source.local) photo(source.sign).then(sign => this.setData({ sign }));
    try {
      const result = await source.list({ mode: "hot" });
      this.setData({ hot: result.items.map(show), categories: result.categories.slice(0, 8),
        day: result.batch || "", loading: false });
      if (source.local) thumbnails(this, "hot", result.items);
    } catch { this.setData({ loading: false, error: true }); }
  },
  hideSign() { this.setData({ sign: "" }); },
  search(e) { getApp().browse({ q: e.detail.value }); },
  enter(e) { getApp().browse(e.currentTarget.dataset); },
  wish() { wx.switchTab({ url: "/pages/wish" }); }
});
