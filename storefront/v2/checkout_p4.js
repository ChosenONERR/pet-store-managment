// Simulation rules only. The host provides identity, catalog and an isolated state snapshot.
const unit = require("./checkout_unit");
const copy = value => JSON.parse(JSON.stringify(value));
const lifetime = 15 * 60 * 1000;
const denied = "无法查看这张结算单";

function rehearsal({owner, catalog, wallet, quote, cents, now = Date.now, state={},newCode=()=>String(Math.floor(Math.random()*1000000)).padStart(6,"0")}) {
  if (typeof owner !== "string" || !owner.trim()) throw Error("缺少模拟店主");
  const invites=new Map(state.invites), previews=new Map(state.previews), orders=new Map(state.orders);
  const attempts=new Map(state.attempts);
  let serial=state.serial || 0;
  function snapshotState(){
    return {serial,orders:[...orders],invites:[...invites],previews:[...previews],attempts:[...attempts]};
  }
  function issue(goods,time){
    for(let n=0;n<12;n++){
      const code=newCode();
      if(!/^\d{6}$/.test(code)||[...invites.values()].some(i=>i.code===code))continue;
      const id="D"+(++serial),until=time+30*60000;
      invites.set(id,{id,code,until,goods});
      return {link:id,code,until};
    }
    throw Error("暂时无法生成，请重试");
  }
  function expire(time) {
    for(const [key,p] of previews)if(!p.order&&p.until<=time)previews.delete(key);
    for (const order of orders.values())
      if (order.status === "pending" && time >= order.until) order.status = "expired";
    for (const link of invites.values())
      if (time >= link.until && !link.closed) link.closed = true;
  }

  // One held ticket per discount line. Multiple copies of a campaign are interchangeable
  // for the same buyer; a pending order never removes the original claim.
  function held(buyer, campaign, time, except) {
    let count = 0;
    for (const order of orders.values()) {
      if (order === except || order.buyer !== buyer) continue;
      if (order.status !== "paid" && !(order.status === "pending" && time < order.until)) continue;
      if (order.bill.discounts.some(d => d.id === campaign)) count++;
    }
    return count;
  }
  function free(buyer, time, except) {
    return wallet().map(c => ({...c, tickets:c.tickets.filter(t => t.user === buyer)
      .slice(held(buyer, c.id, time, except))}));
  }
  function readItems(selection, time) {
    if (!Array.isArray(selection) || !selection.length || selection.length > 100) throw Error("请先选择商品");
    const batch = catalog();
    if (!batch?.revision || !Number.isSafeInteger(batch.at) || batch.at > time || time-batch.at >= 30*3600000)
      throw Error("商品资料待更新，请稍后重试");
    let original = 0, subtotal = 0;
    const seen = new Set();
    const lines = selection.map(row => {
      const {id, qty} = row || {};
      if (typeof id !== "string" || !id || seen.has(id)) throw Error("请重新选择规格");
      seen.add(id);
      const item = batch.find(id);
      if (!item || item.id !== id || !item.inStock || item.shortStock) throw Error("商品已下架或缺货，请重选");
      const minimum = item.minimum ?? 1;
      if (!Number.isSafeInteger(minimum) || minimum < 1 || !Number.isSafeInteger(qty) || qty < minimum ||
          !Number.isSafeInteger(item.quantity) || qty > Math.min(9999,item.quantity)) throw Error("请核对起购量和剩余数量");
      const price = cents(item.discountPrice ?? item.originalPrice);
      const regular = cents(item.originalPrice ?? item.discountPrice);
      if (!(price > 0 && regular >= price)) throw Error("商品价格待核对");
      const identity = JSON.stringify([item.name,item.brand,item.spec,unit(item),minimum,item.stripsPerBox]);
      if (row.identity !== undefined && row.identity !== identity) throw Error("商品规格已变化，请重选");
      original += regular * qty;
      subtotal += price * qty;
      return {id,qty,identity,name:item.name,spec:item.spec || "",code:item.code,unit:unit(item),price,regular};
    });
    if (subtotal > 999999999) throw Error("超出模拟金额上限");
    return {revision:batch.revision,lines,original,subtotal};
  }
  function calculate(buyer, selection, time, except) {
    const goods = readItems(selection, time);
    let offers = free(buyer,time,except);
    if (except) offers = offers.filter(c=>except.bill.discounts.some(d=>d.id===c.id));
    const best = quote(goods.subtotal,offers,buyer,time);
    return {...goods,discounts:best.lines,due:best.due};
  }
  function snapshot(order) {
    return copy({id:order.id, assisted:!!order.link, status:order.status, createdAt:order.createdAt, until:order.until, bill:order.bill});
  }
  function handle(actor,event) {
    if (typeof actor !== "string" || !actor.trim() || !event) throw Error(denied);
    const time = now();
    expire(time);
    const admin = actor === owner;
    const link = invites.get(event.link);
    const order = orders.get(event.id);
    switch (event.action) {
      case "invite": {
        if(!admin)throw Error(denied);
        return issue(readItems(event.lines,time),time);
      }
      case "renew":
      case "withdraw": {
        if(!admin||!link||link.closed||link.buyer)throw Error("选购码已失效或已领取");
        const result=event.action==="renew"?issue(readItems(link.goods.lines,time),time):{closed:true};
        link.closed=true;
        return result;
      }
      case "inspect":
      case "load": {
        if(admin)throw Error(denied);
        const last=attempts.get(actor);
        if(last && time<last.until && last.count>=5)return {error:"尝试次数过多，请稍后再试"};
        const hit=typeof event.code==="string"&&/^\d{6}$/.test(event.code)&&
          [...invites.values()].find(i=>i.code===event.code&&!i.closed);
        if(!hit || (hit.buyer && hit.buyer!==actor)){
          const counter=last&&time<last.until?last:{count:0,until:time+60000};
          counter.count++;
          attempts.set(actor,counter);
          return {error:"选购码无效、已失效或已被领取"};
        }
        const goods=readItems(hit.goods.lines,time);
        const count=goods.lines.reduce((n,r)=>n+r.qty,0);
        if(event.action==="inspect")return {count};
        hit.buyer=actor;
        return {count,lines:goods.lines};
      }
      case "preview": {
        if(admin||event.link!==undefined)throw Error(denied);
        const bill=calculate(actor,event.lines,time);
        const key="Q"+(++serial),until=time+lifetime;
        previews.set(key,{buyer:actor,bill,until});
        return {key,bill:copy(bill),until};
      }
      case "submit": {
        const p = previews.get(event.key);
        if (!p || p.buyer !== actor) throw Error(denied);
        if (p.order) return snapshot(orders.get(p.order));
        if (time >= p.until) throw Error("结算单已失效或已提交");
        const bill = calculate(actor,p.bill.lines,time);
        if (JSON.stringify(bill)!==JSON.stringify(p.bill)) throw Error("价格或优惠已变化，请重新核对");
        // Two tabs may have previewed the same unticketed cart before either submitted.
        const existing=[...orders.values()].find(o=>o.buyer===actor && o.status==="pending" &&
          JSON.stringify(o.bill.lines)===JSON.stringify(bill.lines));
        if (existing) throw Error("相同商品已有待付订单，请查看订单记录");
        const id = "M"+(++serial);
        const created = {id,buyer:actor,bill,createdAt:time,until:p.until,status:"pending"};
        orders.set(id,created);
        p.order = id;
        return snapshot(created);
      }
      case "cancel":
      case "simulate": {
        if (!order || (order.buyer !== actor && !(admin && event.action==="cancel"))) throw Error(denied);
        if (order.status !== "pending") return snapshot(order);
        if (event.action==="cancel") order.status="cancelled";
        else {
          // Recheck the same units and held coupons, never silently charge a new amount.
          try {
            const fresh = calculate(actor,order.bill.lines,time,order);
            order.status = JSON.stringify(fresh)===JSON.stringify(order.bill) ? "paid" : "changed";
          } catch {
            order.status = "changed";
          }
        }
        return snapshot(order);
      }
      case "history": {
        const rows = [...orders.values()].filter(o=>admin||o.buyer===actor).reverse().map(snapshot);
        const links=admin?[...invites.values()].filter(i=>!i.closed).reverse()
          .map(i=>({link:i.id,code:i.code,until:i.until,claimed:!!i.buyer,goods:copy(i.goods)})):[];
        return {orders:rows,links};
      }
      default: throw Error(denied);
    }
  }
  return {handle,snapshotState,held:(buyer,id)=>held(buyer,id,now())};
}
module.exports={rehearsal};
