const call=require("./order_call");
const camera=require("./checkout_camera");
const {find}=require("./sample");
const {idPattern}=require("./source");
const modal=options=>new Promise(resolve=>wx.showModal({...options,
  success:r=>resolve(r.confirm),fail:()=>resolve(false)}));
const toast=title=>wx.showToast({title,icon:"none"});
const snapshot=app=>JSON.stringify([app.lines,[...app.unchecked]]);

module.exports={
  helpPick(){
    if(this.data.scanning||this.data.copying||this.data.paying||this.data.pickOpen||this.confirming)return;
    getApp().overlay(true);
    this.pickSession={};
    this.setData({pickOpen:true,pickFocus:true,pickBusy:false,pickValue:"",pickError:""});
  },
  closePick(){
    if(!this.pickSession)return;
    this.pickSession=null;
    getApp().overlay(false);
    this.setData({pickOpen:false,pickFocus:false,pickValue:"",pickBusy:false});
  },
  orders(){
    if(this.data.pickBusy)return;
    this.closePick();
    wx.navigateTo({url:"/pages/orders"});
  },
  pastePick(){
    const token=this.pickSession;
    if(!token||this.data.pickBusy)return;
    wx.getClipboardData({success:r=>{
      if(token!==this.pickSession||this.data.pickBusy)return;
      const code=r.data.trim();
      if(!/^\d{6}$/.test(code))return this.setData({pickError:"请复制完整的 6 位数字"});
      this.loadPick(code);
    },fail:()=>{if(token===this.pickSession)this.setData({pickError:"无法粘贴，请直接输入"});}});
  },
  typePick(e){
    if(!this.pickSession||this.data.pickBusy)return;
    const code=e.detail.value.replace(/\D/g,"").slice(0,6);
    this.setData({pickValue:code,pickError:""});
    if(code.length===6)this.loadPick(code);
    return code;
  },
  async loadPick(code){
    const token=this.pickSession;
    if(!token||this.data.pickBusy||!/^\d{6}$/.test(code))return;
    const app=getApp(),before=snapshot(app),source=app.source;
    const current=()=>this.pickSession===token&&source===app.source;
    const count=Object.values(app.lines).reduce((n,q)=>n+q,0);
    this.setData({pickBusy:true,pickValue:code,pickFocus:false,pickError:""});
    try{
      if(count){
        const result=await call("inspect",{code});
        if(!current())return;
        if(!await modal({title:"替换整个购物车？",content:"当前购物车有 "+count+" 件商品（含未勾选），将全部替换为店主选购的 "+result.count+" 件商品。",confirmText:"确认替换",cancelText:"保留原车"})){
          if(current())this.closePick();
          return;
        }
      }
      if(!current())return;
      if(before!==snapshot(app))throw Error("购物车已变化，请重新输入");
      const {lines,count:loaded}=await call("load",{code});
      if(!current())return;
      if(before!==snapshot(app))throw Error("购物车已变化，请重新输入");
      const next={};
      if(!Array.isArray(lines)||!lines.length||lines.length>100)throw Error("清单异常，请联系店主");
      for(const {id,qty,price,spec} of lines){
        const p=find(id);
        if(!idPattern.test(id)||next[id]||!p?.inStock||p.shortStock||!Number.isSafeInteger(qty)||
          qty<(p.minimum||1)||qty>p.quantity||(p.spec||"")!==spec||
          Math.round((p.discountPrice??p.originalPrice)*100)!==price)throw Error("商品已变化，请联系店主重新选购");
        next[id]=qty;
      }
      // Save the whole selection, never clear the existing cart ahead of a failed write.
      try{wx.setStorageSync(app.key,next);}
      catch{throw Error("无法保存，请检查手机存储后重试");}
      clearTimeout(this.timer);
      this.run=(this.run||0)+1;
      camera.reset(this);
      app.busy=new Set();
      app.lines=next;
      app.snapshots={};
      app.unchecked=new Set();
      app.select([],true);
      this.details.clear();
      this.changed=null;
      this.closePick();
      this.setData({grouped:false});
      await this.reload();
      toast("已载入店主选购的 "+loaded+" 件商品");
    }catch(e){
      if(current())this.setData({pickBusy:false,pickError:e.message,pickValue:"",pickFocus:true});
    }
  },
  async checkout(){
    const d=this.data;
    if(d.checking||d.pending||d.paying||d.walletFailed||d.walletPending||!d.count||d.pickOpen)return;
    const visit=this.visit,app=getApp(),before=snapshot(app);
    const lines=Object.entries(app.lines).filter(([id])=>!app.unchecked.has(id)).map(([id,qty])=>({id,qty}));
    const total=d.total;
    this.setData({paying:true});
    let submitting=false;
    try{
      const {key,bill}=await call("preview",{lines});
      if(visit!==this.visit)return;
      if(before!==snapshot(app)||bill.due!==Math.round(Number(total)*100)){
        toast("金额或商品有变化，请重新核对");
        return;
      }
      if(!await modal({title:"合计 ¥"+total,content:"共 "+d.count+" 件，确认提交订单并模拟付款？不会实际扣款。",confirmText:"模拟付款"}))return;
      if(visit!==this.visit)return;
      if(before!==snapshot(app)||d.total!==total)return toast("购物车已变化，请重新核对");
      submitting=true;
      const order=await call("submit",{key});
      if(order.status==="pending")await call("simulate",{id:order.id});
      if(visit===this.visit)this.orders();
    }catch(e){
      if(visit!==this.visit)return;
      if(submitting||e.message.includes("已有待付")){
        if(await modal({title:"请核对订单状态",content:e.message+"。请先查单，避免重复提交。",confirmText:"查看记录"})&&visit===this.visit)this.orders();
      }else toast(e.message);
    }finally{
      this.setData({paying:false});
      if(visit===this.visit)this.onShow();
    }
  }
};
