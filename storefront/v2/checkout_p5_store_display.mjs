// One loading message for the whole feed. Never cover a reused product image.
export function applyDisplay(edit){
  edit("pages/home.wxml",'<view class="heading" wx:if="{{hot.length}}">好物精选</view>',`<view class="heading" wx:if="{{hot.length || loading}}">好物精选</view>
  <view wx:if="{{loading && !hot.length}}" class="tile-photo tile-wait">
    <text class="paw">🐾</text>
    <text>正在加载好物…</text>
  </view>`);
  edit("pages/home.wxml",'wx:if="{{loading}}">正在找好物','wx:if="{{loading && hot.length}}">正在找好物');
  applyPictures(edit);
}

// Use a temporary 5:4 JPEG; never put a signed gallery URL into the share payload.
function friendPhoto(page,item){
  return new Promise(resolve=>{
    const url=item.images?.[0];
    if(!url || !wx.canvasToTempFilePath || !page.createSelectorQuery)return resolve("");
    page.createSelectorQuery().select("#friend-photo").node(result=>{
      const node=result?.node;
      if(!node)return resolve("");
      try{
        const photo=node.createImage();
        photo.onerror=()=>resolve("");
        photo.onload=()=>{
          try{
            if(page.data.detail?.id!==item.id || page.data.detail.images[0]!==url ||
              !photo.width || !photo.height)return resolve("");
            node.width=600;
            node.height=480;
            const ctx=node.getContext("2d");
            ctx.fillStyle="#ffffff";
            ctx.fillRect(0,0,600,480);
            const ratio=Math.min(600/photo.width,480/photo.height);
            const w=photo.width*ratio,h=photo.height*ratio;
            ctx.drawImage(photo,(600-w)/2,(480-h)/2,w,h);
            wx.canvasToTempFilePath({canvas:node,fileType:"jpg",quality:0.9,
              destWidth:600,destHeight:480,success:r=>resolve(r.tempFilePath),fail:()=>resolve("")});
          }catch{resolve("");}
        };
        photo.src=url;
      }catch{resolve("");}
    }).exec();
  }).catch(()=>"");
}

function applyPictures(edit){
  edit("checkout_cover.js",'this.setData({src:"",loaded:false});','this.setData({src:"",loaded:false,failed:false});');
  edit("checkout_cover.js",/if\(this.request===request&&src\)this.setData\(\{src\}\);\s+}\).catch\(\(\)=>\{\}\);/,
    `if(this.request===request)this.setData({src:src||"",failed:!src});
      }).catch(()=>{if(this.request===request)this.setData({failed:true});});`);
  edit("checkout_cover.wxml",'<text wx:if="{{!loaded}}" aria-label="商品图片占位">🐾</text>',
    `<view wx:if="{{!loaded}}" style="text-align:center"><view>🐾</view>
      <view wx:if="{{large}}" style="font-size:26rpx;color:#786658">{{failed?'图片暂不可用':'加载中…'}}</view>
    </view>`);
  edit("pages/catalog.js","if (this.pending === request && !quick) wx.showToast",
    "if (this.pending === request && quick && !this.data.mainReady)this.setData({mainFailed:true});\n      if (this.pending === request && !quick) wx.showToast");
  edit("pages/catalog.wxml",'<view wx:if="{{opening}}" class="sub wait">正在加载详情…</view>',
    '<view wx:if="{{opening}}" class="gallery tile-wait"><text class="paw">🐾</text><text>加载中…</text></view>');
  edit("pages/catalog.wxml",'<block wx:if="{{detail || opening}}">',
    `<canvas type="2d" id="friend-photo" style="position:fixed;left:-700px;top:0;width:600px;height:480px;pointer-events:none"/>
  <block wx:if="{{detail || opening}}">`);
  edit("share.js","function register(route, page) {",friendPhoto.toString()+"\nfunction register(route, page) {");
  edit("share.js",/const item = product\(this.data\);\s+return \{\s+title:item/,
    "const item = product(this.data);\n      const card={\n        title:item");
  edit("share.js",/imageUrl:"\/share_friends.jpg"\s+};/,`imageUrl:"/share_friends.jpg"
      };
      if(!item || this.data.mainFailed)return card;
      const picture=item.images?.length ? friendPhoto(this,item) :
        Promise.resolve().then(()=>getApp().source.detail(item.id)).then(p=>{
          if(!p || p.id!==item.id)return "";
          return friendPhoto(this,{id:item.id,images:p.gallery});
        }).catch(()=>"");
      return {...card,promise:picture.then(imageUrl=>imageUrl?{...card,imageUrl}:card)};`);
}
