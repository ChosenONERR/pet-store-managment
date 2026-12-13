Page({
  data: { wish: "", wishes: [] },
  onShow() {
    const app = getApp();
    this.setData({ wishes: app.wishes, wish: app.wanted || this.data.wish });
    app.wanted = "";
  },
  edit(e) { this.setData({ wish: e.detail.value }); },
  save() {
    const wish = this.data.wish.trim();
    if (!wish || wish.length > 200) return;
    const app = getApp();
    app.wishes = [wish, ...app.wishes.filter(value => value !== wish)].slice(0, 20);
    this.setData({ wishes: app.wishes, wish: "" });
    wx.showToast({ title: "已暂存本机", icon: "none" });
  }
});
