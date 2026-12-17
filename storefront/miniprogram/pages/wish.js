const { normalizeWish } = require("../need_guard.js");

const contact = require("../contact");
Page({
  ...contact.methods,
  data: { owner: contact.owner, hasContact: contact.available, contactOpen: false, wish: "", hint: "", sending: false, connected: false,
    example: "例如：能进些无香、好铲的豆腐猫砂吗？我想要XX品牌的猫粮/狗粮" },
  onShow() {
    const app = getApp();
    app.syncPage(this, "pages/wish");
    this.setData({ connected: !!app.source.submitWish, wish: this.data.wish || app.wanted || "" });
    app.wanted = "";
    const text = app.restockWish;
    app.restockWish = "";
    if (!text || this.data.wish === text) return;
    const fill = () => this.setData({ wish:text, hint:"" });
    if (!this.data.wish) fill();
    else wx.showModal({ title:"替换未发出的心愿？", content:text, confirmText:"替换", cancelText:"保留原文",
      success:({confirm}) => { if (confirm) fill(); } });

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
    const request = this.request;
    const visible = () => (!getApp().activeTab || getApp().activeTab === "pages/wish") && !this.data.contactOpen;
    const notice = (title, content, contactOwner = false) => {
      this.setData({ hint: title + "。" + content });
      if (!visible()) return;
      const offer = contactOwner && this.data.hasContact;
      wx.showModal?.({
        title, content, showCancel: !!offer, cancelText: "稍后再说",
        confirmText: offer ? "联系店主" : "知道了",
        success: ({confirm}) => { if (offer && confirm) this.openContact(); }
      });
    };
    const delivered = () => notice("已转交店主", "谢谢你的建议，店主会认真查看。");
    const unconfirmed = () => notice("暂未确认送达", "内容已保留，请先别重复提交。着急的话，可以直接联系店主。", true);
    wx.hideKeyboard?.();
    this.setData({ sending: true, hint: "正在提交心愿…" });
    let timer;
    // Keep the request alive on a slow network, but stop blocking the page.
    if (this.pendingWish === request) {
      this.setData({ sending:false });
      unconfirmed();
      return;
    }
    const pending = Promise.resolve().then(() => source.submitWish(request));
    const handle = result => {
      if (request !== this.request || this.data.wish.trim() !== request.text) return;
      if (result?.id !== request.id) throw Error();
      if (result.rejected === true) {
        notice("心愿未提交", "内容已保留，请直接联系店主。", true);
        return;
      }
      if (result.queued === true && result.saved === false && result.notified === false) {
        this.request = null;
        this.setData({ wish:"" });
        notice("心愿已收到", "正在转交店主，无需重复提交。");
        source.watchWish?.(result, status => {
          if (this.request || this.data.wish || status?.id !== request.id) return;
          if (status.saved === true && status.notified === true && status.queued === false) delivered();
          else if (status.failed === true || status.pending === true)
            notice("暂未确认转交", "心愿已保存，无需重复提交。如需帮助，请直接联系店主。", true);
        });
        return;
      }
      if (result.queued || result.saved !== true) throw Error();
      if (result.notified !== true) {
        notice("心愿已记录", "还没确认通知到店主。着急的话，可以直接联系店主。", true);
        return;
      }
      this.setData({ wish: "" });
      this.request = null;
      delivered();
    };
    try {
      const timeout = Symbol();
      const result = await Promise.race([pending, new Promise(resolve => {
        timer = setTimeout(() => resolve(timeout), 6000);
      })]);
      if (result === timeout) {
        unconfirmed();
        this.pendingWish = request;
        pending.then(handle).catch(() => {
          if (request === this.request && this.data.wish.trim() === request.text)
            this.setData({hint:"暂未确认送达，内容已保留。请直接联系店主。"});
        }).finally(() => {
          if (this.pendingWish === request) this.pendingWish = null;
        });
      } else handle(result);
    } catch {
      unconfirmed();
    } finally {
      clearTimeout(timer);
      this.setData({ sending: false });
    }
  }
});
