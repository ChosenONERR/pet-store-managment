const contact = require("../contact");
const { cart, summarize, shoppingList } = require("../basket");
const { photo } = require("../source");
Page({
  ...contact.methods,
  data: { lines: [], units: 0, owner: contact.owner, hasContact: contact.available, contactOpen: false },
  onShow() {
    const app = getApp();
    app.syncPage(this, "pages/cart");
    app.refreshCart = () => { if (!this.changing) return this.reload(); };
    return this.reload();
  },
  onHide() { this.run++; getApp().refreshCart = null; },
  onUnload() { this.onHide(); },
  async reload() {
    const app = getApp(), { source, snapshots } = app;
    const lines = { ...app.lines };
    const run = this.run = (this.run || 0) + 1;
    const current = () => this.run === run && source === app.source;
    const ids = Object.keys(lines), details = new Map();
    this.setData({ ...cart(lines, () => false, snapshots, app.unchecked), local: source.local, checking: true });
    while (ids.length) {
      await Promise.all(ids.splice(0, 4).map(async id => {
        try { details.set(id, await source.detail(id)); }
        catch { details.set(id, false); }
      }));
      if (!current()) return;
    }
    const revisions = new Set([...details.values()].map(item => item?.revision).filter(Boolean));
    if (revisions.size > 1) details.clear(); // Never total mixed prices during a switchover.
    const result = cart(lines, id => details.get(id), snapshots, app.unchecked);
    for (const row of result.lines) {
      const p = details.get(row.id);
      if (p) {
        app.remember(p, row.qty);
        row.photo = snapshots[row.id].photo;
      } else if (p === null && snapshots[row.id]) snapshots[row.id].validQty = 0;
      if (row.stale && row.checked) {
        const d = new Date(row.checked);
        row.last = (d.getMonth()+1) + "/" + d.getDate() + " " + d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
      }
    }
    app.saveDisplay();
    this.setData({ ...result, checking: false });
    if (source.local) result.lines.forEach((row, index) => {
      if (!row.thumb) return;
      photo(row.thumb).then(path => {
        if (!current() || !path || !snapshots[row.id]) return;
        this.setData({ ["lines[" + index + "].photo"]: path });
        snapshots[row.id].photo = path;
        app.saveDisplay();
      });
    });
  },
  async change(e) {
    if (this.data.checking) return;
    const { id, by } = e.currentTarget.dataset;
    const line = this.data.lines.find(item => item.id === id);
    this.changing = true;
    this.setData({ checking: true });
    try { await getApp().change(id, Number(by), line?.minimum); }
    finally { this.changing = false; }
    if (getApp().refreshCart) return this.reload();
  },
  toggle(e) {
    if (this.data.checking) return;
    const app = getApp(), id = e.currentTarget.dataset.id;
    if (id) app.select([id], app.unchecked.has(id));
    else app.select(Object.keys(app.lines), !this.data.allSelected);
    this.setData(summarize(this.data.lines, app.unchecked));
  },
  copy() {
    const data = shoppingList(this.data);
    if (data) wx.setClipboardData({ data: this.data.local ? data : "【模拟商品】\n" + data });
  },
  browse() { getApp().browse({}); }
});
