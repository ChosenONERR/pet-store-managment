// One private two-hour synthetic run. The caller can only advance fixed checks.
// No user-supplied buyer, item, amount, payment receipt or destination is accepted.
const assert = require("node:assert/strict");
const denied = Object.freeze({denied:true});
const table = "checkout_p5_trial01";
const duration = 7200000;
const stages = [["prepare"],["submitA","submitB"],["cancel"],["close"],
  ["left","right"],["paidA","paidB"],["conflict"]];
const buyer = "synthetic-buyer";
const items = ["cat","dog"].map(id => ({id,name:id+" food",code:id,spec:"1.5kg",
  originalPrice:60,discountPrice:49,inStock:true,quantity:10}));
const cart = id => [{id,qty:2}];

function mockResult(order,state) {
  const ids = {appid:"fake-app",mchid:"fake-shop",out_trade_no:order.id,trade_state:state};
  if (state !== "SUCCESS") return ids;
  return {...ids,transaction_id:"simulated-once",trade_type:"JSAPI",payer:{openid:buyer},
    amount:{total:order.bill.due,payer_total:order.bill.due,currency:"CNY",payer_currency:"CNY"}};
}

function step(cfg,state,op,time,orderRehearsal) {
  const terms = {type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
    start:cfg.start,end:cfg.start+duration,useStart:cfg.start,useEnd:cfg.start+duration};
  const api = orderRehearsal({appid:"fake-app",mchid:"fake-shop",now:()=>time,
    maxDue:20000,maxAge:duration,snapshot:state.book,
    grants:[{id:"synthetic-ticket",openid:buyer,terms}],
    catalog:()=>({at:cfg.start,approved:true,revision:"synthetic",find:id=>items.find(i=>i.id===id)})});
  const preview = id => api.preview(buyer,cart(id));
  const status = id => api.status(buyer,id);
  const query = (id,result) => api.applyVerifiedQuery(id,result).action;
  switch (op) {
    case "prepare":
      state.submitA = preview("cat").key;
      state.submitB = preview("cat").key;
      break;
    case "submitA":
    case "submitB": {
      const {order,intent} = api.submit(buyer,state[op]);
      assert.equal(order.bill.due,8800);
      if (state.first) {
        assert.equal(order.id,state.first);
        assert.equal(intent,undefined);
      } else {
        assert.equal(intent.amount.total,8800);
        state.first = order.id;
      }
      break;
    }
    case "cancel": {
      assert.throws(()=>api.status("other",state.first),/不可访问/);
      assert.equal(api.cancel(buyer,state.first).confirming,true);
      assert.equal(query(state.first,null),"query_again");
      assert.equal(query(state.first,mockResult(status(state.first),"NOTPAY")),"request_close");
      assert.equal(preview("dog").bill.due,9800);
      break;
    }
    case "close": {
      assert.equal(query(state.first,mockResult(status(state.first),"CLOSED")),"close_and_release");
      state.left = preview("cat").key;
      state.right = preview("dog").key;
      break;
    }
    case "left":
    case "right":
      if (!state.winner) {
        const {order,intent} = api.submit(buyer,state[op]);
        assert.equal(intent.amount.total,8800);
        state.winner = order.id;
      } else {
        assert.throws(()=>api.submit(buyer,state[op]),/重新核对/);
        state.rejected = true;
      }
      break;
    case "paidA":
    case "paidB": {
      const action = query(state.winner,mockResult(status(state.winner),"SUCCESS"));
      assert.equal(action,state.redeemed ? "unchanged" : "pay_and_redeem");
      state.redeemed = true;
      break;
    }
    case "conflict": {
      const {order} = api.submit(buyer,preview("cat").key);
      assert.equal(order.bill.due,9800);
      assert.equal(query(order.id,mockResult(order,"SUCCESS")),"manual_review");
      assert.equal(status(order.id).status,"review");
      state.conflict = order.id;
      break;
    }
    default: throw Error("unknown step");
  }
  state.book = api.snapshotState();
}

function audit(state) {
  const {orders,occupied,transactions} = state.book;
  const rows = new Map(orders);
  assert.equal(rows.size,3);
  assert.equal(rows.get(state.first).status,"closed");
  assert.equal(rows.get(state.winner).status,"paid");
  assert.equal(rows.get(state.winner).due,8800);
  assert.equal(rows.get(state.conflict).review,"transaction_reused");
  assert.equal(state.rejected,true);
  assert.deepEqual(occupied,[["synthetic-ticket",state.winner]]);
  assert.deepEqual(transactions,[["simulated-once",state.winner]]);
  return {simulated:true,closed:1,paid:1,review:1,redeemed:1,due:8800};
}

exports.run = async (cfg,event,getCollection,orderRehearsal,now=Date.now) => {
  const active = () => {
    const t = now();
    return Number.isSafeInteger(cfg.start) && cfg.start>0 && t>=cfg.start && t<cfg.start+duration;
  };
  if (!active() || !/^[a-f0-9]{32}$/.test(cfg.batch) || event?.batch!==cfg.batch ||
      Object.keys(event).sort().join(",")!=="batch,op" ||
      !(event.op==="audit" || stages.flat().includes(event.op))) return denied;
  const col = getCollection(table);
  for (let attempt=0; attempt<4; attempt++) {
    if (!active()) return denied;
    const row = (await col.where({_id:cfg.batch}).get()).data[0];
    if (!row || !active() || row.start!==cfg.start) return denied;
    const state = JSON.parse(row.payload);
    if (state.done.length!==row.rev || !Number.isSafeInteger(row.rev)) return denied;
    const pending = stages.find(group=>group.some(op=>!state.done.includes(op)));
    if (event.op==="audit") return pending ? denied : {...audit(state),rev:row.rev};
    if (state.done.includes(event.op)) return {simulated:true,replay:true,rev:row.rev};
    if (!pending?.includes(event.op)) return denied;
    step(cfg,state,event.op,now(),orderRehearsal);
    state.done.push(event.op);
    const payload = JSON.stringify(state), rev = row.rev+1;
    if (!active() || Buffer.byteLength(payload)>100000) return denied;
    const saved = await col.where({_id:cfg.batch,rev:row.rev,start:cfg.start}).update({data:{rev,payload}});
    if (saved.stats.updated===1) return {simulated:true,rev,retries:attempt};
  }
  return {retry:true};
};

exports.main = async event => {
  try {
    const cfg = require("./policy.json");
    if (event?.batch!==cfg.batch || Date.now()>=cfg.start+duration) return denied;
    const {orderRehearsal} = await import("./checkout_p5_orders.mjs");
    return await exports.run(cfg,event,name=>{
      const cloud = require("wx-server-sdk");
      cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
      return cloud.database().collection(name);
    },orderRehearsal);
  } catch { return {unavailable:true}; }
};
