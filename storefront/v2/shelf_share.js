// Only included in the customer phone build. Never pass through a page query.
const { idPattern } = require("./source");
const { store, copyWechat } = require("./contact");
const title = "常平宠速星｜宠物用品，一站购齐";
const slogan = "正品可查，用心守护每一份陪伴。";

function valid(id) {
  return typeof id === "string" && idPattern.test(id);
}
function register(route, page) {
  const { onLoad, onShow } = page;
  const product = data => route === "catalog" && !data.opening &&
    valid(data.detail?.id) && data.detail.name ? data.detail : null;
  Page({
    ...page,
    ...(route === "home" ? {
      showVisitGift() {
        if (!this.data.hasContact || getApp().singlePage) return;
        this.setData({giftOpen:true});
        getApp().overlay(true);
      },
      closeVisitGift() {
        this.setData({giftOpen:false});
        getApp().overlay(false);
      },
      copyGiftWechat() {
        if (this.data.giftOpen && !getApp().singlePage) copyWechat();
      },
      stopGiftTap() {}
    } : {}),
    onLoad(options) {
      const app = getApp();
      if (app.singlePage) {
        this.setData({ singlePage:true, shopAddress:store.address });
        return;
      }
      if (route === "catalog" && valid(options?.item)) app.route = {id:options.item};
      if (options?.share === "shop" && (route === "cart" || route === "wish")) {
        wx.switchTab({ url:"/pages/home" });
      }
      return onLoad?.call(this, options);
    },
    onShow() {
      if (getApp().singlePage) return;
      return onShow?.call(this);
    },
    onShareAppMessage() {
      const item = product(this.data);
      return {
        title:item ? "常平宠速星｜" + item.name + (item.spec ? " · " + item.spec : "") : title + "\n" + slogan,
        path:item ? "/pages/catalog?item=" + item.id : "/pages/home",
        imageUrl:"/share_friends.jpg"
      };
    },
    onShareTimeline() {
      const item = product(this.data);
      return { title, query:item ? "item=" + item.id : "share=shop", imageUrl:"/share_timeline_400.jpg" };
    }
  });
}

function enter(app, options) {
  if (options?.path === "pages/catalog" && valid(options.query?.item))
    app.route = { id:options.query.item };
}

module.exports = { register, enter };
