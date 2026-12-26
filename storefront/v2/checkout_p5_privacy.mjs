import assert from "node:assert/strict";

// A way to read the official notice, not a replacement for authorization.
export function installPrivacy(files){
  const app=JSON.parse(files.get("mini/app.json"));
  app.usingComponents={...app.usingComponents,"shop-privacy":"/shop_privacy"};
  files.set("mini/app.json",JSON.stringify(app));
  files.set("mini/shop_privacy.json",'{"component":true}');
  files.set("mini/shop_privacy.wxml",'<view class="shop-privacy-link" aria-role="button" bindtap="open">用户隐私保护指引 ›</view>');
  files.set("mini/shop_privacy.wxss",".shop-privacy-link{font-size:26rpx;color:#715022;line-height:1.5;padding:16rpx 0;}");
  files.set("mini/shop_privacy.js",`Component({options:{styleIsolation:"isolated"},methods:{
    open(){
      const fail=()=>wx.showModal({title:"暂时无法打开隐私指引",content:"请检查网络或更新微信后重试，也可向门店咨询。",showCancel:false});
      if(typeof wx.openPrivacyContract!=="function")return fail();
      wx.openPrivacyContract({fail});
    }
  }});`);
  for(const [page,anchor] of [["cart","购物车空空，去选好物</button>"],["wish","<textarea"]]){
    const key="mini/pages/"+page+".wxml",body=files.get(key);
    assert.equal(body.split(anchor).length,2,"隐私入口位置需要核对："+page);
    files.set(key,body.replace(anchor,page==="cart"?anchor+"\n  <shop-privacy/>":"<shop-privacy/>\n  "+anchor));
  }
}
