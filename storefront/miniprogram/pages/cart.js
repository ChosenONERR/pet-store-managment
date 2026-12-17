const contact = require("../contact");
const { cart, summarize, shoppingList, byShelf } = require("../basket");
const { photo } = require("../source");
Page({
  ...contact.methods,
  data: { grouped:false, lines: [], units: 0, owner: contact.owner, hasContact: contact.available, contactOpen: false },
  onShow() {
    const app = getApp();
    app.syncPage(this, "pages/cart");
    app.refreshCart = () => this.reload();
    if (this.lastSource !== app.source) this.photos = null;
    this.changed = null;
    if (!this.details || this.data.offline || this.lastSource !== app.source) this.details = new Map();
    this.lastSource = app.source;
    return this.reload();
  },
  onHide() { clearTimeout(this.timer); this.run++; this.setData({ copying:false }); getApp().refreshCart = null; },
  onUnload() { this.onHide(); },
  render(checking = false, grouped = this.data.grouped) {
    const app = getApp();
    const result = cart(app.lines, id => this.details.get(id), app.snapshots, app.unchecked);
    for (const row of result.lines) {
      if (this.changed?.has(row.id)) row.changed = true;
      row.photo = this.photos?.get(row.id) || row.photo || "";
      if (row.stale && row.checked) {
        const d = new Date(row.checked);
        row.last = (d.getMonth()+1) + "/" + d.getDate() + " " + d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
      }
    }
    const newlyInvalid = result.lines.filter(row => row.disabled && !app.unchecked.has(row.id));
    if (!checking && newlyInvalid.length) app.select(newlyInvalid.map(row => row.id), false);
    if (grouped) result.lines = byShelf(result.lines);
    const {lines,...patch} = result;
    // Keep list nodes mounted while quantities and quotes change. Reorder only on an actual move.
    const oldLines = this.data.lines;
    if (oldLines.length !== lines.length || lines.some((row,i)=>oldLines[i].id!==row.id)) patch.lines = lines;
    else lines.forEach((row,i) => {
      const old = oldLines[i];
      if (Object.keys({...old,...row}).some(key => old[key] !== row[key])) patch["lines["+i+"]"] = row;
    });
    this.setData({ ...patch, grouped, local:app.source.local, checking });
  },
  async reload() {
    clearTimeout(this.timer);
    const app = getApp(), { source, snapshots } = app;
    const run = this.run = (this.run || 0) + 1;
    const current = () => this.run === run && source === app.source;
    const ids = Object.keys(app.lines);
    let details = new Map();
    if (!this.photos || this.expiry <= Date.now()) {
      this.photos = new Map();
      this.expiry = Date.now() + 600000;
    }
    if (!this.details.size || ids.length !== this.data.lines.length ||
        this.data.lines.some(row => row.qty !== app.lines[row.id])) {
      this.details = new Map();
      this.render(!!ids.length);
    }
    if (source.quote && ids.length) {
      try { details = await source.quote(ids, ids.some(id => !this.photos.has(id))); }
      catch { details.clear(); }
    } else {
      while (ids.length) {
        await Promise.all(ids.splice(0, 4).map(async id => {
          try { details.set(id, await source.detail(id)); }
          catch { details.set(id, false); }
        }));
        if (!current()) return false;
      }
    }
    if (!current()) return false;
    const revisions = new Set([...details.values()].map(item => item?.revision).filter(Boolean));
    if (revisions.size > 1) details.clear();
    this.details = details;
    const changed = new Set();
    for (const id of Object.keys(app.lines)) {
      const p = details.get(id);
      if (p) {
        const old = snapshots[id];
        if (old?.validQty && (old.discountPrice || old.originalPrice) !== (p.discountPrice || p.originalPrice))
          changed.add(id);
        app.remember(p, app.lines[id]);
        if (p.stockOnly && p.thumb) this.photos.set(id,p.thumb);
      } else if (p === null && snapshots[id]) snapshots[id].validQty = 0;
    }
    this.changed = changed;
    app.saveDisplay();
    this.render();
    if (source.local && !source.quote) this.data.lines.forEach(row => {
      if (!row.thumb || row.stockOnly) return;
      photo(row.thumb).then(path => {
        if (!current() || !path || !snapshots[row.id]) return;
        const i = this.data.lines.findIndex(v => v.id===row.id);
        if (i < 0) return;
        this.photos.set(row.id,path);
        this.setData({ ["lines[" + i + "].photo"]: path });
        snapshots[row.id].photo = path;
        app.saveDisplay();
      });
    });
    return true;
  },
  confirm(options, action) {
    if (this.confirming) return;
    this.confirming = true;
    const app = getApp(), before = JSON.stringify(app.lines);
    wx.showModal({ ...options, confirmColor:"#cc391f", cancelText:"取消",
      success:({confirm}) => {
        if (!confirm || app.activeTab !== "pages/cart") return;
        if (JSON.stringify(app.lines) !== before)
          return wx.showToast({ title:"购物车已变化，请重试", icon:"none" });
        action();
      },
      complete:() => { this.confirming = false; }
    });
  },
  clearCart() {
    if (!this.data.units) return;
    this.confirm({ title:"清空购物车？", content:"将移除购物车中的全部"+this.data.units+"件商品，清空后无法恢复。", confirmText:"确认清空" }, () => {
      clearTimeout(this.timer);
      this.run++;
      getApp().clearCart();
      this.details.clear();
      this.photos.clear();
      this.render(false, false);
    });
  },
  change(e) {
    const { id, by } = e.currentTarget.dataset, app = getApp();
    const line = this.data.lines.find(item => item.id === id);
    if (!line || (Number(by)>0 && (!this.details.get(id) || line.disabled && !line.below))) return;
    const apply = () => {
      const previous = app.lines[id];
      app.applyLine(id, Number(by), line.minimum || 1, this.details.get(id), true);
      if (app.lines[id] === previous) return;
      this.run++;
      clearTimeout(this.timer);
      this.render();
      if (Object.keys(app.lines).length) this.timer = setTimeout(() => this.reload(), 320);
    };
    if (Number(by) === -1 && app.lines[id] <= (line.minimum || 1)) {
      const label = line.name.slice(0,22) + (line.spec ? " · "+line.spec : "");
      return this.confirm({title:"移除商品？",content:"确定将「"+label+"」移出购物车吗？",confirmText:"移除"}, apply);
    }
    apply();
  },
  group() {
    this.render(this.data.checking, !this.data.grouped);
  },
  toggle(e) {
    const app = getApp(), id = e.currentTarget.dataset.id;
    const selectable = this.data.lines.filter(row => !row.disabled && (!id || row.id===id));
    if (!selectable.length) return;
    app.select(selectable.map(row=>row.id), id ? app.unchecked.has(id) : !this.data.allSelected);
    // Don't send every signed thumbnail back to the WebView on a checkbox tap.
    const {lines,...patch} = summarize(this.data.lines,app.unchecked);
    lines.forEach((row,i) => {
      if (row.checkedItem !== this.data.lines[i].checkedItem) patch["lines["+i+"].checkedItem"] = row.checkedItem;
    });
    this.setData(patch);
  },
  async copy() {
    const before = shoppingList(this.data);
    if (!before || this.data.copying) return;
    this.setData({ copying:true });
    try {
      if (!await this.reload()) return;
      const data = shoppingList(this.data);
      if (!data || before !== data)
        return wx.showToast({ title:data ? "清单有变化，请核对后再复制" : "核价未完成，请重试", icon:"none" });
      wx.setClipboardData({ data: this.data.local ? data : "【模拟商品】\n" + data });
    } finally { this.setData({ copying:false }); }
  },
  browse() { getApp().browse({}); }
});
