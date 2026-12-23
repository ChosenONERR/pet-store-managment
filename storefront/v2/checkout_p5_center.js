const call=require("../cart_service");
const {receipt}=require("../order_view");
const beijing=ms=>new Date(ms+8*3600000).toISOString().slice(0,16).replace("T"," ");
function row(order){
  const {id,status,confirming,createdAt,pickedUpAt}=order;
  const paid=status==="paid"&&!!order.receipt;
  const refunded=status==="refunded",refunding=status==="refunding";
  const state=refunded?"已全额退款":refunding?"退款处理中":paid?(pickedUpAt?"已提货":"待自提"):
    status==="pending"?(confirming?"付款确认中":"待付款"):status==="closed"?"已关闭":"待核对";
  const bill=receipt(order.bill);
  const deadline=status==="pending"&&Number.isSafeInteger(order.until)?
    new Date(order.until+8*3600000).toISOString().slice(0,19).replace("T"," "):"";
  const paymentHint=order.recheck==="ready"?"自动核对已暂停。核对原单不会再次扣款，超时未付将尝试关单。":
    order.recheck==="waiting"?"结果尚未确认，请一分钟后刷新。确认付款前请勿交货。":
    status==="review"?"请核对原单，暂勿重复付款或交货。":
    status==="closed"&&order.releasedCount?"已解除 "+order.releasedCount+" 张券的占用，原有效期不变。":
    deadline?"付款截止 "+deadline+"。超时未付将在微信确认后关闭。":"";
  bill.discounts.forEach((d,i)=>{d.id=String(i);});
  const r=order.refund;
  const couponResult=r?[r.returned?"已退回 "+r.returned+" 张券，原有效期不变":"",
    r.expired?r.expired+" 张券已过期，未退回":""].filter(Boolean).join("；"):"";
  return {id,tail:id.slice(-8),state,paid,bill,created:beijing(createdAt),paymentHint,canRecheck:order.recheck==="ready",
    reportHint:order.report==="reported"?"已向微信上报自提":order.report?"微信上报结果待核对，请勿重复交货。":"",
    amountLabel:refunded?"已退":refunding||paid?"实付":"订单金额",
    refundHint:refunding?"正在核对原路退款，请稍后刷新。":refunded?"原路退款已确认 · "+beijing(r.confirmedAt):"",
    couponResult,
    summary:bill.items.map(i=>i.name).join("、"),
    confirmed:order.receipt?beijing(order.receipt.confirmedAt):"",
    collected:pickedUpAt?beijing(pickedUpAt):""};
}

Page({
  data:{shop:false,orders:[],busy:false,more:false,error:"",expanded:"",canManage:false,canPickup:false,canRefund:false},
  onLoad(query){
    const shop=query.mode==="shop";
    this.setData({shop});
    wx.setNavigationBarTitle({title:shop?"店主订单管理":"我的订单"});
  },
  onShow(){this.visible=true;return this.refresh();},
  onHide(){this.visible=false;clearTimeout(this.watch);},
  onUnload(){this.onHide();},
  watchShop(){
    clearTimeout(this.watch);
    if(!this.visible||!this.data.shop||!this.data.canManage)return;
    this.watch=setTimeout(()=>{
      if(!this.visible)return;
      if(this.data.busy||this.data.expanded||this.data.orders.length>10)return this.watchShop();
      return this.refresh();
    },15000);
  },
  manage(){
    if(this.data.canManage)wx.navigateTo({url:"/pages/orders?mode=shop"});
  },
  toggle(e){
    const {id}=e.currentTarget.dataset;
    this.setData({expanded:this.data.expanded===id?"":id});
  },
  refresh(){return this.read(false);},
  more(){if(this.data.more)return this.read(true);},
  async read(append){
    if(this.data.busy)return;
    const {shop,orders}=this.data;
    const offset=append?this.offset:0;
    this.setData({busy:true,error:""});
    try{
      const r=await call(shop?"shopOrders":"myOrders",{offset});
      if(shop&&!r.canManage)throw Error();
      const rows=new Map((append?orders:[]).map(o=>[o.id,o]));
      for(const o of r.orders)rows.set(o.id,row(o));
      if(shop){
        const fresh=r.orders.filter(o=>o.status==="paid"&&o.receipt&&!o.pickedUpAt&&!this.notified?.has(o.id));
        if(this.visible&&!append&&this.notified&&fresh.length)
          wx.showToast({icon:"none",title:fresh.length===1?"新收款 "+rows.get(fresh[0].id).bill.due:"新收款 "+fresh.length+" 笔"});
        if(!this.notified)this.notified=new Set();
        for(const o of fresh)this.notified.add(o.id);
      }
      this.offset=offset+r.orders.length;
      this.setData({orders:[...rows.values()],more:r.more,canManage:r.canManage,canPickup:r.canPickup,canRefund:r.canRefund===true});
    }catch{
      this.setData({orders:[],more:false,canManage:false,canPickup:false,canRefund:false,
        error:shop?"无法读取门店订单，请用店主微信刷新。":"暂时无法读取订单，请刷新重试。"});
    }finally{this.setData({busy:false});this.watchShop();}
  },
  async recheck(e){
    const {busy,shop,canManage,orders,expanded}=this.data;
    const order=orders.find(o=>o.id===e.currentTarget.dataset.id);
    if(busy||!shop||!canManage||!order?.canRecheck||order.id!==expanded)return;
    this.setData({busy:true,error:""});
    try{
      const r=await call("recheckPayment",{orderId:order.id});
      if(r.order?.id!==order.id)throw Error();
      const updated=row(r.order);
      this.setData({orders:orders.map(o=>o.id===order.id?updated:o)});
      wx.showToast({title:updated.state,icon:"none"});
    }catch{
      this.setData({error:"未取得核对结果，请刷新原单，确认付款前请勿交货。",
        orders:orders.map(o=>o.id===order.id?{...o,canRecheck:false}:o)});
    }finally{this.setData({busy:false});}
  },
  async refund(e){
    const {busy,shop,canRefund,orders,expanded}=this.data;
    const order=orders.find(o=>o.id===e.currentTarget.dataset.id);
    if(busy||!shop||!canRefund||!order?.paid||order.id!==expanded)return;
    this.setData({busy:true});
    try{
      const yes=await new Promise(resolve=>wx.showModal({
        title:"原路退回 "+order.bill.due+"？",
        content:"订单尾号 "+order.tail+"。"+(order.collected?"已提货，请先确认已收回商品。":"退款后不可交货。")+
          (order.bill.discounts.length?"退款成功后退回仍有效的券，过期不补。":""),
        confirmText:order.collected?"收回并退":"确认退款",confirmColor:"#ad3615",cancelText:"取消",
        success:r=>resolve(r.confirm),fail:()=>resolve(false)
      }));
      if(!yes)return;
      const r=await call(order.collected?"refundReturned":"refundOrder",{orderId:order.id});
      if(r.order?.id!==order.id||!["refunding","refunded","review"].includes(r.order.status))throw Error();
      const updated=row(r.order);
      this.setData({orders:orders.map(o=>o.id===order.id?updated:o)});
      wx.showToast({title:updated.state,icon:"none"});
    }catch{
      this.setData({error:"退款结果未核实，请刷新查看原单，勿重复退款或交货。",canPickup:false,canRefund:false});
    }finally{this.setData({busy:false});}
  },
  async pickup(e){
    const {busy,shop,canPickup,orders,expanded}=this.data;
    const order=orders.find(o=>o.id===e.currentTarget.dataset.id);
    if(busy||!shop||!canPickup||!order||order.id!==expanded||!order.paid||order.collected)return;
    this.setData({busy:true});
    try{
      const yes=await new Promise(resolve=>wx.showModal({
        title:"确认已交货？",content:"订单尾号 "+order.tail+" · 实付 "+order.bill.due+"。请核对顾客订单和商品，交货后再确认。",
        confirmText:"已交货",cancelText:"暂不确认",success:r=>resolve(r.confirm),fail:()=>resolve(false)
      }));
      if(!yes)return;
      const r=await call("confirmPickup",{orderId:order.id});
      if(r.order?.id!==order.id||!r.order.pickedUpAt||r.order.status!=="paid")throw Error();
      this.setData({orders:orders.map(o=>o.id===order.id?row(r.order):o)});
      wx.showToast({title:"已确认提货"});
    }catch{
      this.setData({error:"交货结果未核实，请刷新查看原单，勿重复交货。",canPickup:false,canRefund:false});
    }finally{this.setData({busy:false});}
  }
});
