// Second, explicitly approved pickup check. Never reset or replace any reservation.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
export const earliest=Date.parse("2026-12-24T01:00:00+08:00");
export const trigger="StoreCheck02";
export const phone="outputs/checkout_store_D45UER/phone";
export const num=n=>Number(n?.$numberLong??n?.$numberInt??n?.$numberDouble??n);
export function onTime(){
  assert(Date.now()>=earliest&&Date.now()<earliest+3600000);
}
const hash=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32);
export async function checkUnused(db,policy){
  const {collection:find,appid,mchid,env,revision}=policy;
  const scope=hash([mchid,env]);
  const read=(filter,projection)=>db({find,filter,projection:{_id:0,...projection},limit:3},"QUERY");
  const [orders,windows,trial,campaign]=await Promise.all([
    read({kind:"order"},{"value.status":1,"value.due":1,"value.refund.status":1,"value.refund.amount":1}),
    read({kind:"window"},{_id:1,start:1,revision:1,pickupAllowed:1}),
    read({kind:"trial"},{_id:1}),
    read({kind:"campaign"},{_id:1})]);
  const order=orders[0]?.value;
  assert(orders.length===1&&order.status==="paid"&&num(order.due)===1&&
    order.refund?.status==="refunded"&&num(order.refund.amount)===1);
  assert(windows.length===1&&windows[0]._id==="storeWindow01"&&windows[0].revision===revision&&
    windows[0].pickupAllowed===false&&num(windows[0].start)+7200000<=Date.now());
  assert.deepEqual(trial,[{_id:hash(["trial",scope,appid])}]);
  assert.deepEqual(campaign,[{_id:hash(["campaign",scope,hash([appid,1])])}]);
}
