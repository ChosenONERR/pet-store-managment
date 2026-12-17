const store = {
  name: "宠速星宠物用品店",
  address: "东莞市常平镇环常南路322号绿地商业广场4栋114室",
  longitude: 114.019898, latitude: 22.946452, scale: 18
};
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
  updateHeader() {
    let info = {}, menu;
    try { info = wx.getWindowInfo?.() || wx.getSystemInfoSync?.() || {}; } catch {}
    try { menu = wx.getMenuButtonBoundingClientRect?.(); } catch {}
    const width = info.windowWidth || 375;
    const status = info.statusBarHeight || info.safeArea?.top || 24;
    const valid = menu?.height > 0 && menu.top >= status && menu.top < status + 30 &&
      menu.left > width / 2 && menu.left < width;
    const row = valid ? 2 * (menu.top - status) + menu.height : 44;
    const right = valid ? width - menu.left + 10 : 106;
    const logo = Math.min(54, Math.floor(row * 1.45));
    const font = Math.min(18, Math.floor((width - right - logo - 20) / store.name.length));
    this.setData({ nav: { height: status + row, status, right, logo, font, name: store.name } });
  },
  onResize() { this.updateHeader(); },
  address() {
    wx.setClipboardData({ data: store.address });
  },
  navigate() {
    const fallback = () => wx.showModal({
      title: "暂时无法打开地图", content: store.address, confirmText: "复制地址",
      success: ({ confirm }) => { if (confirm) this.address(); }
    });
    if (!wx.openLocation) return fallback();
    wx.openLocation({ ...store, fail: err => {
      if (!/cancel/i.test(err?.errMsg || "")) fallback();
    } });
  },
  openGuide() { wx.switchTab({ url:"/pages/guide" }); },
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
module.exports = { store, owner, available, dial, copyWechat, methods };
