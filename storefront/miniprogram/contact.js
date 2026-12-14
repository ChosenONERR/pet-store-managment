const owner = require("./owner");
const available = !!(owner.phone && owner.wechat && owner.card);
function dial() {
  if (available) wx.makePhoneCall({ phoneNumber: owner.phone, fail: err => {
    if (!/cancel/i.test(err.errMsg || "")) wx.showModal({ title: "请手动拨打", content: owner.phone, showCancel: false });
  } });
}
function copyWechat() {
  if (available) wx.setClipboardData({
    data: owner.wechat, showToast: false,
    success: () => wx.showToast({ title: "微信号已复制到剪贴板", icon: "none", duration: 1800 }),
    fail: () => wx.showModal({ title: "请手动添加微信", content: owner.wechat, showCancel: false })
  });
}
const methods = {
  dial, copyWechat,
  openContact() {
    if (!available) return;
    wx.hideKeyboard?.();
    getApp().overlay(true);
    this.setData({ contactOpen: true });
  },
  closeContact() {
    this.setData({ contactOpen: false });
    getApp().overlay(false);
  },
  previewCard() { wx.previewImage({ urls: [owner.card], current: owner.card }); },
  stopScroll() {}
};
module.exports = { owner, available, dial, copyWechat, methods };
