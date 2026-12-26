import { applyDisplay } from "./checkout_p5_store_display.mjs";
// Shipped in checkout_lookup.js. Only a fresh lookup can select the SKU.
async function scanProduct(scene,mode,previous,preview){
  const app=getApp(),source=app.source;
  source.connect();
  const quote=id=>{
    const ids=Object.keys(app.lines);
    if(!ids.includes(id))ids.push(id);
    return source.quote(ids.length<=100?ids:[id],false);
  };
  const lookup=lookupId(scene);
  // For another scan of the last label, overlap two reads. Never trust the hint alone.
  const parallel=previous?quote(previous).catch(()=>null):null;
  const id=await lookup;
  if(typeof id!=="string"||!/^p-\d{39}$/.test(id))return {state:"invalid"};
  if(mode!=="cart"){
    const product=await source.detail(id);
    return product?{state:"ok",product}:{state:"removed"};
  }
  const pending=id===previous?parallel:quote(id);
  // Pictures never block quantity, price, or the scanner's stock checks.
  const show=item=>{
    if(item?.id===id && source===app.source && source.currentScan(item))preview?.(item);
  };
  show(source.peek(id));
  source.detail(id).then(show).catch(()=>{});
  const rows=await pending;
  if(!rows||source!==app.source)throw Error("核价未完成");
  const product=rows.get(id);
  if(!product)return {state:"removed"};
  if(!source.currentScan(product))throw Error("货架已变化");
  show(product);
  return {state:"ok",product,rows};
}


// Only a WeChat code launch may add from outside. Shares and ordinary returns cannot.
function applyScanFeedback(edit,view){
  const camera=(from,to)=>edit("checkout_camera.js",from,to);
  camera("pages\\/catalog\\?scene=(t2_[\\w-]{20})$", "pages\\/(?:catalog|cart)\\?scene=(t2_[\\w-]{20})(?:&scancode_time=\\d+)?$");
  camera("if(app.singlePage)return;",`app.scanArrival=null;
  if(app.singlePage)return;
  const code=options?.query?.scene;
  if(options?.path==="pages/cart" && [1047,1048,1049].includes(options.scene) &&
     typeof code==="string" && /^t2_[A-Za-z0-9_-]{20}$/.test(code)){
    const stamp=options.query.scancode_time;
    const key=code+":"+(stamp||"");
    if(app.lastScanEntry!==key){
      app.lastScanEntry=key;
      app.scanArrival=code;
    }
  }`);
  camera("scanNext(){","scanNext(event,arrival){");
  camera("if(this.attempt||this.confirming||getApp().singlePage)return;",
    "if(this.attempt||this.confirming||this.data.paying||getApp().singlePage)return;");
  camera('const accept=this.reader.begin("cart");',`const preview=item=>{
      if(ticket!==this.attempt||ticket.hidden||ticket.shown)return;
      ticket.shown=true;
      this.setData({scanItem:{id:item.id,name:item.name,code:item.code,shelf:item.shelf,
        spec:item.spec||"",pending:true}});
    };
    const accept=this.reader.begin("cart",preview);`);
  camera("let patch={};","let patch={},rows;");
  camera("const result=await accept(sceneOf(response));",`const scene=sceneOf(response);
          if(typeof scene==="string" && /^t2_[A-Za-z0-9_-]{20}$/.test(scene)){
            this.walletCheck=null;
            this.setData({scanItem:{pending:true,name:"正在读取商品…"},canUndo:false,walletPending:true});
            app.overlay(true);
            ticket.opened=true;
          }
          const result=await accept(scene);`);
  camera("const item=app.snapshots[result.id];","rows=result.rows;\n            const item=app.snapshots[result.id];");
  camera("this.setData({...patch,scanning:false});",`if(ticket.opened&&!patch.scanItem)this.closeScan();
        this.setData({...patch,scanning:false});
        if(ticket.opened||ticket.refreshOnReturn||arrival){
          this.checkWallet(this.visit);
          if(rows||ticket.refreshOnReturn||arrival)app.refreshCart?.(rows);
        }`);
  camera("wx.scanCode({","if(arrival)return finish({result:arrival});\n      wx.scanCode({");
  // Closing while waiting invalidates the scanner ticket, even if the quote later succeeds.
  camera("this.setData({scanItem:null});",`const cancel=this.attempt?.opened;
      if(cancel)stop(this);
      this.setData({scanItem:null});
      if(cancel && this.visit){
        this.checkWallet(this.visit);
        getApp().refreshCart?.();
      }`);
  view('<view class="sale-spec">{{scanItem.spec', '<view wx:if="{{scanItem.id}}" class="sale-spec">{{scanItem.spec');
  view('<view class="cart-meta">{{scanItem.shelf', '<view wx:if="{{scanItem.id}}" class="cart-meta">{{scanItem.shelf');
  view('<view class="scan-summary">','<view wx:if="{{scanItem.pending}}" class="cart-meta">正在核对价格和库存…</view>\n        <view wx:else class="scan-summary">');
  view('      <view class="scan-links">','      <view wx:if="{{!scanItem.pending}}" class="scan-links">');
  view('<button bindtap="scanNext">继续扫码','<button wx:if="{{!scanItem.pending}}" bindtap="scanNext">继续扫码');
}

// Apply only the final phone feedback. Fail closed if the original template drifts.
export function applyFeedback(files){
  function edit(key,from,to){
    const path="mini/"+key, text=files.get(path).toString();
    if(text.split(from).length!==2)throw Error("候选模板不匹配："+key);
    files.set(path,text.replace(from,()=>to));
  }
  const cart=(from,to)=>edit("pages/cart.js",from,to);
  const view=(from,to)=>edit("pages/cart.wxml",from,to);
  const wish=(from,to)=>edit("pages/wish.wxml",from,to);
  edit("pages/guide.wxml","仅限到店自提，不提供配送。","当前只能到店自提，配送服务正在开发中。");

  // One short-lived handoff per request. Share only pending reads, never a settled balance.
  edit("cart_service.js","module.exports=async(action,fields)=>{",`let pendingTickets;
module.exports=(action,fields)=>{
  if(action!=="myTickets" || fields.offset!==0){
    if(!["preview","myOrders","shopOrders","myTickets"].includes(action))pendingTickets=null;
    return invoke(action,fields);
  }
  if(pendingTickets)return pendingTickets;
  const request=readTickets().finally(()=>{if(pendingTickets===request)pendingTickets=null;});
  pendingTickets=request;
  return request;
};
async function readTickets(){
  const delays=[0,250,750];
  for(let attempt=0;attempt<delays.length;attempt++){
    const delay=delays[attempt];
    if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
    try{return await invoke("myTickets",{offset:0});}
    catch(error){if(error?.denied || attempt===delays.length-1)throw error;}
  }
}
async function invoke(action,fields){`);
  edit("cart_service.js",'if(!result||result.denied||result.unavailable)',
    'if(result?.denied)throw Object.assign(Error("无法核对订单"),{denied:true});\n  if(!result||result.unavailable)');
  edit("wallet.js","if(request!==generation)return;","if(request!==generation)return result.canManage===true;");
  edit("wallet.js","reserved:c.status===\"available\"?0:1}));",
    'reserved:c.status==="available"?0:1}));\n  return result.canManage===true;');
  cart('    this.setData({deskAccess:false});','');
  cart(/    Promise\.resolve\(\)\.then\(\(\)=>require\("\.\.\/desk"\)\("access"\)\)\.then\(result=>\{\r?\n[^\n]*deskAccess:true[^\n]*\n    \}\).catch\(\(\)=>\{\}\);/,"");
  cart('this.visit=null; this.setData({deskAccess:false});','this.visit=null;');
  cart('require("../wallet").refresh().then(()=>{','require("../wallet").refresh().then(owner=>{');
  cart("this.setData({walletPending:false});","this.setData({walletPending:false,deskAccess:owner===true});");
  cart(/\.catch\(\(\)=>\{\s+if\(this\.visit===visit\)this\.setData\(\{walletPending:false,walletFailed:true\}\);/,
    `.catch(error=>{
      if(this.visit===visit)this.setData({walletPending:false,walletFailed:true,
        deskAccess:!error?.denied && this.data.deskAccess===true});`);
  cart("app.refreshCart = () => this.reload();",
    "app.refreshCart = rows => { if (this.data.walletFailed && !rows) this.checkWallet(visit); return this.reload(rows); };");
  const start="this.setData({walletPending:true,walletFailed:false});";
  const resume="this.restoreCheckout(); this.resumeScan(); return this.reload();";
  cart(resume,"");
  cart(start,`this.restoreCheckout();
    const arrival=app.scanArrival;
    app.scanArrival=null;
    if (arrival && !this.data.paying && !this.confirming) {
      require("../checkout_camera").stop(this);
      this.closeScan();
      return this.scanNext(null,arrival);
    }
    if (this.attempt?.hidden && this.attempt.camera) {
      this.attempt.refreshOnReturn = true;
      return this.resumeScan();
    }
    this.checkWallet(visit);
    return this.reload();
  },
  checkWallet(visit) {
    const check=this.walletCheck={};
    `+start);
  cart(/if\(this\.visit!==visit\)return;\s+this\.setData\(\{walletPending:false,deskAccess/, "if(this.visit!==visit||this.walletCheck!==check)return;\n      this.setData({walletPending:false,deskAccess");
  cart("if(this.visit===visit)this.setData({walletPending:false,walletFailed:true,", "if(this.visit===visit && this.walletCheck===check)this.setData({walletPending:false,walletFailed:true,");
  applyScanFeedback(edit,view);

  edit("checkout_lookup.js","module.exports=async scene=>","const lookupId=async scene=>");
  edit("checkout_lookup.js",/if\(!result\?\.id\)return .*?;\};$/,
    "return result?.id;};\nmodule.exports="+scanProduct.toString()+";");
  // A/B/A scans can overlap the same two reads as A/A. Never bypass lookup.
  edit("checkout_scan.js","function begin(mode)", "function begin(mode,preview)");
  edit("checkout_scan.js","result=await resolve(scene);",
    `const hint=mode==="cart" && [...added.values()].find(entry=>entry.scene===scene);
        result=await resolve(scene,mode,hint?.id,preview);`);
  edit("checkout_scan.js",/added\.set\(id,last\);\s+app\.refreshCart\?\.\(\);/,
    "added.set(id,last);\n      if(preview)return {state:'added',id,qty,rows:result.rows};\n      app.refreshCart?.(result.rows);");
  // Hand the exact quote directly to the existing cart reconciliation path, once.
  cart("async reload() {","async reload(scanRows) {");
  // The view uses photo. Keep the original signed thumb on the quote only.
  cart('row.photo = this.photos?.get(row.id) || row.photo || "";',
    'row.photo = this.photos?.get(row.id) || row.photo || "";\n      if (row.stockOnly) delete row.thumb;');
  cart("    if (!this.details.size ||",`    for (const id of ids) {
      const thumb = source.peek?.(id)?.thumb;
      if (thumb?.startsWith("https://")) this.photos.set(id,thumb);
    }
    const fromScan = scanRows instanceof Map && scanRows.size === ids.length &&
      ids.every(id => scanRows.has(id) && (!scanRows.get(id) || source.currentScan(scanRows.get(id))));
    if (fromScan) details = scanRows;
    else if (!this.details.size ||`);
  cart("    if (source.quote && ids.length) {","    if (!fromScan && source.quote && ids.length) {");
  cart(/    \} else \{\s+while \(ids.length\) \{/, "    } else if (!fromScan) {\n      while (ids.length) {");
  edit("checkout_cover.js",'if(e.currentTarget.dataset.sku===this.data.sku)this.setData({src:"",loaded:false});',
    `const sku=e.currentTarget.dataset.sku;
      if(sku!==this.data.sku)return;
      this.setData({src:"",loaded:false,failed:true});`);

  // Reuse thumbnails only. Prices, quantities and eligibility always come from a new quote.
  edit("source.js","async function query(data) {","function connect() {");
  edit("source.js","  const ticket = ++serial;", "}\nasync function query(data) {\n  connect();\n  const ticket = ++serial;");
  edit("source.js","const shelf = {",`const pages = new Map(), fetching = new Map();
const shelf = {
  connect,
  currentScan(item) { return item.revision === version; },
  async cover(id, large) {
    const cached = this.peek(id);
    if (!large && cached?.thumb?.startsWith("https://")) return cached.thumb;
    if (!large && !inflight.has(id)) return "";
    let item;
    try { item = await this.detail(id); }
    catch { item = this.peek(id); }
    if (item?.id !== id || !this.currentScan(item)) return "";
    const full = large && item.gallery?.find(url => url?.startsWith("https://"));
    return large ? (full || "") : (item.thumb?.startsWith("https://") ? item.thumb : "");
  },`);
  // The first quote initializes the version; the concurrent first picture is still pending.
  edit("source.js","previews.clear(); details.clear(); inflight.clear();",
    "pages.clear(); previews.clear(); details.clear(); if (version) inflight.clear();");
  edit("source.js",'    const page = await query({ action: "list", q, category, offset, mode });',`    const key = JSON.stringify([q,category,offset,mode]);
    const hit = pages.get(key);
    if (hit && hit.until > Date.now() && hit.page.revision === version) return hit.page;
    if (fetching.has(key)) return fetching.get(key);
    const request = this.fetchPage({ q, category, offset, mode });
    fetching.set(key, request);
    try {
      const page = await request;
      if (page.revision !== version) throw Error("货架版本已切换");
      pages.set(key,{ page, until:Date.now()+30000 });
      if (pages.size > 12) pages.delete(pages.keys().next().value);
      return page;
    } finally { fetching.delete(key); }
  },
  async fetchPage({ q, category, offset, mode }) {
    const page = await query({ action: "list", q, category, offset, mode });`);
  edit("app.js","this.useSource(selectSource(options?.query));",`this.useSource(selectSource(options?.query));
    if (!options?.path || options.path === "pages/home") {
      this.source.list({mode:"hot"}).catch(()=>{});
      this.source.list().catch(()=>{});
    } else if(options.path==="pages/catalog"){
      if(options.query?.item)this.source.detail(options.query.item).catch(()=>{});
      this.source.list().catch(()=>{});
    }`);
  edit("app.js","this.route = route;",`this.route = route;
    if (route?.id) this.source.detail(route.id).catch(()=>{});
    else if (route?.q || route?.category)
      this.source.list({ q:route.q || "", category:route.category || "" }).catch(()=>{});`);
  // Each subsequent ten-card load also needs at least two five-item pages.
  // Render only through the existing cursor, revision and eligibility checks.
  // Start nonessential requests only after the first cards, or a bounded grace period.
  edit("pages/home.js","    try { const w=require",`    this.updateSlides();
    const visit=this.bannerVisit={};
    const app=getApp();
    app.syncPage(this,"pages/home");
    this.setData({words:app.searchTags()});
    if(this.lastLoaded && Date.now()-this.lastLoaded>60000 && !this.data.loading)this.onLoad();
    const extras=()=>{
      if(this.bannerVisit!==visit || visit.started)return;
      visit.started=true;
      this.loadExtras(visit);
    };
    if(this.data.hot.length || !this.data.loading)extras();
    else {
      this.onFirstCards=extras;
      setTimeout(extras,500);
    }
  },
  loadExtras(visit) {
    try { const w=require`);
  edit("pages/home.js",/    this\.updateSlides\(\);\s+const visit=this\.bannerVisit=\{\};\s+require/, "    require");
  edit("pages/home.js",/    const app = getApp\(\);\s+app\.syncPage\(this, "pages\/home"\);[\s\S]*?return this\.onLoad\(\);/,"");
  edit("pages/home.js","      let added = 0;","      let added = 0;\n      const first = this.cursor;");
  edit("pages/home.js",'end: false, day: "", hot: [], categories: []','end: false');
  edit("pages/home.js","    this.seen = new Set();","    this.replacing = true;\n    this.seen = new Set();");
  edit("pages/home.js","if (this.data.day &&","if (!this.replacing && this.data.day &&");
  edit("pages/home.js","const start = this.data.hot.length;", "const start = this.replacing ? 0 : this.data.hot.length;");
  edit("pages/home.js","items.forEach((row, i) =>",`if(this.replacing){
          changes.hot=items.map(card);
          this.replacing=false;
        } else items.forEach((row, i) =>`);
  edit("pages/home.js","        const result = await source.list({ mode, offset });",
    `        const pending = source.list({ mode, offset });
        if (this.cursor === first && offset && offset <= 9995)
          source.list({ mode, offset:offset + 5 }).catch(()=>{});
        const result = await pending;`);
  edit("pages/home.js","        this.setData(changes);",`        this.setData(changes);
        if(!start && items.length)this.onFirstCards?.();`);
  for(const page of ["home","catalog"])
    edit("pages/"+page+".wxml","webp lazy-load/>",'webp lazy-load="{{!(index < 5)}}"/>');
  for(const page of ["home","catalog"]){
    const key="pages/"+page+".js";
    edit(key,/^const \{ (?:photo, )?thumbnails \} = require\("\.\.\/source"\);/m,
      `function card(row) {
  const { thumb, variants, revision, ...view } = show(row);
  return { ...view, photo:thumb?.startsWith("https://") ? thumb : "" };
}`);
    edit(key,"] = show(row);","] = card(row);");
    edit(key,/^[ \t]*if \([^)]+\) thumbnails\(this,[^\n]+/m,"");
  }
  // A hit should not tear down the list while the same query is being read.
  edit("pages/catalog.js","    this.setData({ loading: true, error: false, ...(offset ? {} : { items: [], next: null }) });",
    `    const query=JSON.stringify([category,q]);
    this.setData({ loading:true,error:false,...(offset||this.listKey===query?{}:{items:[],next:null}) });`);
  edit("pages/catalog.js",'      page.items.forEach((row, index) =>',`      if(!offset){
        this.listKey=query;
        changes.items=page.items.map(card);
      } else page.items.forEach((row, index) =>`);
  edit("pages/catalog.js","      this.setData(changes);",`      this.setData(changes);
      if(!offset && !category && !q && page.nextOffset!==null && !this.data.detail && !this.data.opening)
        getApp().source.list({offset:page.nextOffset}).catch(()=>{});`);
  // This build receives signed HTTPS URLs, not local files to download.
  edit("pages/catalog.js",/    const cover = quick\?\.thumb;[\s\S]*?(?=    try \{\s+const p = verified)/,
    `    const display = (item, full) => {
      const { thumb, gallery, ...view } = show(item);
      const images = (full ? gallery : []).filter(url => typeof url === "string" && url.startsWith("https://"));
      const mainReady = !!images.length && this.data.mainReady && item.id===this.data.detail?.id && images[0]===this.data.detail?.images[0];
      this.setData({ detail:{ ...view, images }, mainReady:!!mainReady, mainFailed:full&&!images.length, picture:0, opening:false });
    };
    if (quick) display(quick, Array.isArray(quick.gallery));
    else if (!verified) this.setData({ detail:null, opening:true });
`);
  edit("pages/catalog.js",/      this\.setData\(\{ detail: \{ gallery: \[\],[\s\S]*?Promise\.all\(p\.gallery\.map\(photo\)\)[\s\S]*?(?=    \} catch \{)/,
    "      if (p !== quick || !Array.isArray(quick?.gallery)) display(p, true);\n");
  edit("pages/catalog.js",'        this.setData({ opening: false });',
    '        if (this.data.opening) this.setData({ opening:false });');
  edit("pages/catalog.js","  zoom(e) {",`  slideImage(e) {
    if(this.data.detail?.id===e.currentTarget.dataset.sku)this.setData({picture:e.detail.current});
  },
  mainImage(e) {
    const {sku,url}=e.currentTarget.dataset;
    const detail=this.data.detail;
    if(detail?.id!==sku || !url || detail.images[0]!==url)return;
    this.setData({mainReady:e.type==="load",mainFailed:e.type==="error"});
  },
  zoom(e) {`);
  edit("pages/catalog.wxml",/        <swiper wx:if="\{\{detail.images.length\}\}"[\s\S]*?<view wx:else class="product-main">.*?<\/view>/,
    `        <view class="gallery detail-stage {{detail.variants.length > 4 ? 'compact' : ''}}">
          <swiper wx:if="{{detail.images.length}}" current="{{picture}}" indicator-dots="{{detail.images.length > 1}}" data-sku="{{detail.id}}" bindchange="slideImage">
            <swiper-item wx:for="{{detail.images}}" wx:key="*this">
              <image src="{{item}}" webp mode="aspectFit" data-sku="{{detail.id}}" data-url="{{item}}" bindload="mainImage" binderror="mainImage" bindtap="zoom"/>
            </swiper-item>
          </swiper>
          <view class="detail-preview" wx:if="{{!mainReady && !picture}}">
            <text class="paw">🐾</text>
            <text>{{mainFailed?'图片暂不可用':'加载中…'}}</text>
          </view>
        </view>`);

  const clear='<view wx:if="{{units}}" class="clear-cart" bindtap="clearCart" aria-role="button"><view class="bin"></view>清空购物车</view>';
  const desk='<view wx:if="{{deskAccess}}" class="desk-entry" aria-role="button" bindtap="openDesk">店主工作台 ›</view>';
  view(clear,"");
  view('<view class="bill-row" aria-role="button" bindtap="orders">我的订单 ›</view>',"");
  view(desk,'<view class="cart-actions">'+desk+'<view class="orders-entry" aria-role="button" bindtap="orders">我的订单 ›</view></view>');
  const sort="{{grouped?'恢复原顺序':'按货架找货'}}</view>";
  view(sort,sort+"\n      "+clear);
  view("门店商品 · 仅限到店自提，不支持配送","仅支持自提，配送服务正在开发中");
  wish("不用留姓名和联系方式。留言会保存在店铺内部表格，并私信通知店主。","我们会竭尽全力满足您的需求~");
  wish("<shop-privacy/>","");
  wish('<view class="body">','<view class="body wish-body" style="min-height:calc(100vh - {{nav.height || 68}}px - 118rpx - env(safe-area-inset-bottom))">');
  wish("直接联系店主 ›</view>",'直接联系店主 ›</view>\n  <view class="wish-footer"><shop-privacy/></view>');
  files.set("mini/app.wxss",files.get("mini/app.wxss").toString()+`
.detail-stage { position:relative }
.detail-stage swiper { width:100%;height:100% }
.detail-preview { position:absolute;left:0;right:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;pointer-events:none;background:#fff;font-size:24rpx;color:#786658 }
.detail-preview,.tile-wait { flex-direction:column }
.paw { font-size:64rpx; margin-bottom:12rpx }
.tile-wait { display:flex; align-items:center; justify-content:center; background:#fff6de; color:#786658; font-size:24rpx }
.cart-actions { display:flex; align-items:center; gap:16rpx }
.cart-actions .desk-entry,.cart-actions .orders-entry { order:0; font-size:25rpx; font-weight:700; border-radius:32rpx; padding:16rpx 20rpx; white-space:nowrap }
.cart-actions .desk-entry { background:white; box-shadow:inset 0 0 0 2rpx #edb517 }
.cart-actions .orders-entry { background:#ffcd28 }
.cart-tools .select-all { gap:8rpx; padding-left:0; font-size:26rpx; white-space:nowrap }
.cart-tools .cart-meta { font-size:22rpx; white-space:normal }
.cart-tools .sort-shelf { padding:12rpx 14rpx; background:#ffcd28; border-color:#ffcd28 }
.cart-tools .clear-cart { gap:8rpx; padding:16rpx 0 16rpx 20rpx; white-space:nowrap }
.body.wish-body { box-sizing:border-box; display:flex; flex-direction:column; padding-bottom:20rpx }
.wish-body .wish-footer { margin-top:auto; padding-top:28rpx; text-align:right; align-self:flex-end }
`);
  applyDisplay(edit);
}
