// Simulation rules only. The host provides identity, catalog and an isolated state snapshot.
const unit = require("./checkout_unit");
const copy = value => JSON.parse(JSON.stringify(value));
const lifetime = 15 * 60 * 1000;
const denied = "无法查看这张结算单";

function rehearsal({owner, catalog, wallet, quote, cents, now = Date.now, state={},newLink,newPhrase}) {
  if (typeof owner !== "string" || !owner.trim()) throw Error("缺少模拟店主");
  const invites = new Map(), previews = new Map(), orders = new Map(state.orders);
  let serial = state.serial || 0;
  for(const [id,i] of state.invites||[])invites.set(id,{...i,requests:new Map(i.requests)});
  for(const [key,p] of state.previews||[])previews.set(key,{...p,link:p.link?invites.get(p.link):null});
  function snapshotState(){
    return {serial,orders:[...orders],
      invites:[...invites].map(([id,i])=>[id,{...i,requests:[...i.requests]}]),
      previews:[...previews].map(([key,p])=>[key,{...p,link:p.link?.id}])};
  }
  function expire(time) {
    for(const [key,p] of previews)if(!p.order&&p.until<=time)previews.delete(key);
    for (const order of orders.values())
      if (order.status === "pending" && time >= order.until) order.status = "expired";
    for (const link of invites.values())
      if (time >= link.until && !link.order && !link.closed) link.closed = true;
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
        if (!admin) throw Error(denied);
        const goods = readItems(event.lines,time);
        const id = newLink?newLink():"D"+(++serial), until = time+lifetime;
        invites.set(id,{id,until,goods,requests:new Map()});
        return {link:id,until};
      }
      case "request": {
        if (admin || !link || link.closed || link.buyer) throw Error(denied);
        if (!link.requests.has(actor)) {
          const word=["橘猫","柴犬","布偶","柯基"][Math.floor(Math.random()*4)];
          link.requests.set(actor,newPhrase?newPhrase():word+" "+(++serial));
        }
        return {phrase:link.requests.get(actor),until:link.until};
      }
      case "confirm": {
        if (!admin || !link || link.closed || link.buyer) throw Error(denied);
        const match = [...link.requests].find(([,phrase])=>phrase===event.phrase);
        if (!match) throw Error("短语不一致，请重新核对");
        link.buyer = match[0];
        link.requests.clear();
        return {confirmed:true};
      }
      case "withdraw": {
        if (!admin || !link || link.closed) throw Error(denied);
        const pending = orders.get(link.order);
        if (pending && pending.status !== "pending") throw Error("订单已结束");
        if (pending) pending.status = "cancelled";
        link.closed = true;
        return {closed:true};
      }
      case "preview": {
        if (admin || (event.link !== undefined && (!link || link.buyer !== actor || link.closed || link.order)))
          throw Error(denied);
        const bill = calculate(actor,link ? link.goods.lines : event.lines,time);
        const key = "Q"+(++serial);
        const until = link ? link.until : time+lifetime;
        previews.set(key,{buyer:actor,link,bill,until});
        return {key,bill:copy(bill),until};
      }
      case "submit": {
        const p = previews.get(event.key);
        if (!p || p.buyer !== actor) throw Error(denied);
        if (p.order) return snapshot(orders.get(p.order));
        if (time >= p.until || p.link?.closed || p.link?.order) throw Error("结算单已失效或已提交");
        const bill = calculate(actor,p.bill.lines,time);
        if (JSON.stringify(bill)!==JSON.stringify(p.bill)) throw Error("价格或优惠已变化，请重新核对");
        // Two tabs may have previewed the same unticketed cart before either submitted.
        if (!p.link) {
          const existing=[...orders.values()].find(o=>!o.link && o.buyer===actor && o.status==="pending" &&
            JSON.stringify(o.bill.lines)===JSON.stringify(bill.lines));
          if (existing) throw Error("相同商品已有待付订单，请在我的订单查看或取消");
        }
        const id = "M"+(++serial);
        const created = {id,buyer:actor,bill,link:p.link?.id,createdAt:time,until:p.until,status:"pending"};
        orders.set(id,created);
        p.order = id;
        if (p.link) p.link.order = id;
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
        const links = [...invites.values()].filter(i=>!i.closed&&!i.order&&(admin||i.buyer===actor))
          .map(i=>({link:i.id,until:i.until,confirmed:!!i.buyer,goods:copy(i.goods),
            phrases:admin ? [...i.requests.values()] : []}));
        return {orders:rows,links};
      }
      default: throw Error(denied);
    }
  }
  return {handle,snapshotState,held:(buyer,id)=>held(buyer,id,now())};
}
module.exports={rehearsal};
