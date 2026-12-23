// Customer-only. call(action, fields) is supplied by the candidate bundle;
// the fixed one-cent operator service is never a cart checkout backend.
const money=n=>"¥"+(n/100).toFixed(2);
const changed="商品或优惠已变化，请重新核对";
const waiting="付款结果确认中，请勿重复付款";
const review="订单需店主核对，请勿重复付款";
const cents=s=>/^\d+\.\d{2}$/.test(s)?Math.round(Number(s)*100):NaN;
const compare=(a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0;
const selection=app=>Object.keys(app.lines).filter(id=>!app.unchecked.has(id)).sort()
  .map(id=>({id,qty:app.lines[id]}));

function displayed(d,app){
  if(d.checking||d.pending||d.walletFailed||d.walletPending||!d.count||d.pickOpen||
    d.scanning||app.busy.size||!(cents(d.total)>0))return null;
  const lines=selection(app);
  const rows=d.lines.filter(l=>l.checkedItem);
  if(rows.length!==lines.length||lines.reduce((n,l)=>n+l.qty,0)!==d.count)return null;
  const items=lines.map(({id,qty})=>{
    const row=rows.find(l=>l.id===id);
    if(!row||row.qty!==qty||row.note||row.stale||row.disabled||!(cents(row.price)>0))throw Error(changed);
    return [id,qty,row.name,row.spec||"",row.saleUnit,cents(row.price),
      Math.round((row.originalPrice??row.discountPrice)*100)];
  });
  const discounts=(d.couponLines||[]).map(l=>[l.label,l.amount]);
  return {lines,signature:JSON.stringify([items,discounts,cents(d.total)])};
}
function signatureOf(bill){
  if(!bill||!Array.isArray(bill.lines)||!Array.isArray(bill.discounts)||
      !Number.isSafeInteger(bill.due)||bill.due<1)return false;
  const items=bill.lines.map(l=>[l.id,l.qty,l.name,l.spec||"",l.unit,l.price,l.regular]).sort(compare);
  const discounts=bill.discounts.map(l=>[l.label,money(l.saved)]);
  return JSON.stringify([items,discounts,bill.due]);
}

// Never clear the entire basket. Keep unselected goods and any subsequent edits.
function clearPurchased(platform,app,bill){
  const next={...app.lines};
  for(const {id,qty} of bill.lines){
    if(next[id]!==qty||app.unchecked.has(id)||app.busy.has(id))return false;
    delete next[id];
  }
  platform.setStorageSync(app.key,next);
  app.lines=next;
  for(const {id} of bill.lines)delete app.snapshots[id];
  app.saveDisplay();
  app.badge();
  return true;
}

module.exports=function cartCheckout({platform,call,cashier,wait,application=()=>getApp()}){
  const toast=title=>platform.showToast({title,icon:"none"});
  async function run(page,restore){
    if(page.data.paying||page.confirming||!page.visit)return;
    const app=application(),visit=page.visit,source=app.source;
    const slot=app.key+":checkout-p5";
    let pending;
    try{pending=platform.getStorageSync(slot);}
    catch{return page.setData({paymentHint:"无法读取上次结算，请检查手机存储"});}
    if(!pending&&restore){
      if(page.data.paymentHint)page.setData({paymentHint:""});
      return;
    }
    page.setData({paying:true});
    const visible=()=>page.visit===visit&&source===app.source;
    try{
      let fresh=!pending;
      const current=()=>visible()&&displayed(page.data,app)?.signature===pending.signature;
      if(fresh){
        const basket=displayed(page.data,app);
        if(!basket)return;
        const quote=await call("preview",{lines:basket.lines});
        if(!visible())return;
        if(quote?.paused)return toast("门店暂停新单，请到店咨询");
        const signature=signatureOf(quote?.bill);
        if(!quote?.key||!signature||(quote.pending!==true&&signature!==basket.signature)||
          displayed(page.data,app)?.signature!==basket.signature){
          toast(changed);
          return page.reload();
        }
        // A second device can find the original order without its local key.
        // Its displayed coupon total may differ because the ticket is held.
        fresh=quote.pending!==true;
        if(fresh){
          const ok=await new Promise(resolve=>platform.showModal({
            title:"合计 "+money(quote.bill.due),content:"共 "+page.data.count+" 件 · 到店自提",
            confirmText:"微信支付",success:r=>resolve(r.confirm),fail:()=>resolve(false)
          }));
          if(!ok||!visible())return;
        }
        pending={key:quote.key,signature};
        if(fresh&&!current()){pending=null;return toast(changed);}
        // Persist the reference BEFORE submit. A restart can only resolve it.
        try{platform.setStorageSync(slot,pending);}
        catch{pending=null;return toast("无法保存订单，请检查手机存储");}
      }
      const result=await cashier({platform,wait,async order(op){
        const start=fresh&&op==="start";
        const reply=await call(start?"submit":"resolve",{key:pending.key});
        if(!start&&reply?.abandoned===true&&!reply.order)return {state:"abandoned"};
        const o=reply?.order;
        if(!o)return {state:"checking"};
        if(!/^[a-f0-9]{32}$/.test(o.id)||!pending.signature||signatureOf(o.bill)!==pending.signature||o.status==="review")
          return {state:"review"};
        if(o.status==="closed")return {state:"closed"};
        if(o.status==="refunded"&&o.refund?.confirmedAt)return {state:"refunded"};
        if(o.status==="refunding")return {state:"refunding"};
        if(o.status==="paid"){
          const r=o.receipt;
          if(!r||r.orderId!==o.id||r.amount!==o.bill.due||r.currency!=="CNY"||
            !Number.isSafeInteger(r.confirmedAt))return {state:"review"};
          return {state:"paid",bill:o.bill};
        }
        if(start&&reply.launch&&o.status==="pending"&&!o.confirming&&current())
          return {state:"launch",launch:reply.launch};
        return {state:"checking"};
      }})();
      if(result.state==="refunding"){
        page.setData({paymentHint:"原单退款处理中，请稍后查原单"});
        return;
      }
      if(!["paid","closed","abandoned","refunded"].includes(result.state)){
        page.setData({paymentHint:result.state==="review"?review:waiting});
        return;
      }
      let message=result.state==="closed"?"订单已关闭，商品已保留":changed;
      if(result.state==="refunded")message="原单已退款，商品已保留";
      if(result.state==="paid"){
        let cleared=false;
        try{cleared=source===app.source&&clearPurchased(platform,app,result.bill);}
        catch{ /* Paid even if local storage is full. */ }
        message="已付款 "+money(result.bill.due)+(cleared?"":"，请核对购物车");
      }
      platform.setStorageSync(slot,"");
      page.setData({paymentHint:""});
      toast(message);
    }catch{
      if(pending)page.setData({paymentHint:waiting});
      else if(visible())toast("暂时无法核价，请刷新后重试");
    }finally{
      page.setData({paying:false});
      if(page.visit&&pending){
        if(page.refreshTickets&&visible()){
          page.setData({walletPending:true});
          try{await page.refreshTickets();if(visible())page.setData({walletFailed:false});}
          catch{if(visible())page.setData({walletFailed:true});}
          finally{if(visible())page.setData({walletPending:false});}
        }
        if(visible())await page.reload();
      }
    }
  }
  return {
    checkout(){return run(this,false);},
    restoreCheckout(){return run(this,true);}
  };
};
