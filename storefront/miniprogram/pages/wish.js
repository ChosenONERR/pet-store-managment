const { normalizeWish } = require("../need_guard.js");

Page({
  data: { wish: "", wishes: [], hint: "" },
  onShow() {
    const app = getApp();
    this.setData({ wishes: app.wishes, wish: app.wanted || this.data.wish, hint: "" });
    app.wanted = "";
  },
  edit(e) { this.setData({ wish: e.detail.value, hint: "" }); },
  save() {
    const wish = normalizeWish(this.data.wish);
    if (!wish) {
      this.setData({ hint: this.data.wish.trim() && this.data.wish.trim().length <= 200
        ? "请去掉手机号、微信号或邮箱，再记下心愿。" : "请输入 1 至 200 字的商品需求。" });
      return;
    }
    const app = getApp();
    app.wishes = [wish, ...app.wishes.filter(value => value !== wish)].slice(0, 20);
    this.setData({ wishes: app.wishes, wish: "", hint: "已记在本次心愿里，未发送给店主。" });
  }
});
