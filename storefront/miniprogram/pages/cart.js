const { cart } = require("../basket");
const { thumbnails } = require("../source");
Page({
  data: { lines: [], total: "0.00", count: 0 },
  async onShow() {
    const { source, lines } = getApp();
    const run = this.run = (this.run || 0) + 1;
    this.setData({ local: source.local, checking: true });
    const ids = Object.keys(lines), details = new Map();
    // Limit concurrent detail requests and never total cached prices after failure.
    while (ids.length) {
      await Promise.all(ids.splice(0, 4).map(async id => {
        try { details.set(id, await source.detail(id)); }
        catch { details.set(id, false); }
      }));
      if (this.run !== run) return;
    }
    const result = cart(lines, id => details.get(id));
    this.setData({ ...result, checking: false });
    if (source.local) thumbnails(this, "lines", result.lines);
  },
  async change(e) {
    if (this.data.checking) return;
    const { id, by } = e.currentTarget.dataset;
    this.setData({ checking: true });
    const line = this.data.lines.find(item => item.id === id);
    await getApp().change(id, Number(by), line?.minimum);
    return this.onShow();
  },
  browse() { getApp().browse({}); }
});
