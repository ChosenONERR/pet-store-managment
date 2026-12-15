const { normalizeWish } = require("../need_guard.js");

const contact = require("../contact");
Page({
  ...contact.methods,
  data: { owner: contact.owner, hasContact: contact.available, contactOpen: false, wish: "", hint: "", sending: false, connected: false,
    example: "例如：\n我想要大包的狗粮，鸡肉口味。\n店铺会搞活动吗？\n可以多进一些无香猫砂吗？" },
  onShow() {
    const app = getApp();
    app.syncPage(this, "pages/wish");
    this.setData({ connected: !!app.source.submitWish, wish: this.data.wish || app.wanted || "" });
    app.wanted = "";
  },
  edit(e) { this.setData({ wish: e.detail.value, hint: "" }); },
  async save() {
    if (this.data.sending) return;
    const wish = normalizeWish(this.data.wish);
    if (!wish) {
      this.setData({ hint: "" });
      wx.showToast({ title: this.data.wish.trim() ? "请勿填写联系方式，留言限 200 字。" : "先写点想告诉店主的话吧。", icon: "none", duration: 1800 });
      return;
    }
    const { source } = getApp();
    if (!source.submitWish) {
      this.setData({ hint: "当前为只读预览，留言还没有发出。" });
      return;
    }
    if (this.request?.text !== wish) {
      const id = Date.now().toString(16).padStart(12, "0") +
        Array.from({ length: 20 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
      this.request = { id: "wish-" + id, text: wish };
    }
    this.setData({ sending: true, hint: "" });
    try {
      const result = await source.submitWish(this.request);
      if (result?.id === this.request.id && result.queued === true && !result.saved && !result.notified) {
        this.request = null;
        this.setData({ wish:"", hint:"心愿已收到，正在转交店主，无需重复提交。" });
        return;
      }
      if (result?.id !== this.request.id || !result.saved) throw Error();
      if (!result.notified) {
        this.setData({ hint: "留言已记录，店主提醒尚未确认。再次提交可重试提醒。" });
        return;
      }
      this.setData({ wish: "", hint: "收到啦！感谢您的建议，店主会认真查看的。" });
      this.request = null;
    } catch {
      this.setData({ hint: "尚未确认送达，内容已保留，请稍后重试。" });
    } finally { this.setData({ sending: false }); }
  }
});
