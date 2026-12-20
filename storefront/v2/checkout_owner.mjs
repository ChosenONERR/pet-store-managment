import {caller} from "./shelf_caller.cjs";

// Synthetic P1 data only. The principal is supplied by the host, never by the event.
const orders = [
  ["A108", "18:36", "待付款", "代客选货", "豆腐猫砂", "原味 2.5kg", 2, 2490],
  ["A107", "17:58", "已收款", "顾客自选", "冻干鸡胸肉", "50g", 1, 1850],
  ["A106", "16:25", "已收款", "代客选货", "外出牵引绳", "橙色 M 码", 1, 3900],
  ["A105", "15:12", "已退款", "顾客自选", "棉绳玩具", "海星款", 1, 1250],
  ["A104", "14:05", "已收款", "顾客自选", "猫条", "金枪鱼味 15g", 5, 190],
  ["A103", "11:42", "待付款", "代客选货", "宠物湿巾", "80 抽", 1, 990]
].map(([id,time,status,channel,name,spec,qty,price]) =>
  ({id,time,status,channel,name,spec,qty,price,total:qty*price}));

export function ownerDesk(trustedOwner) {
  if (typeof trustedOwner !== "string" || !trustedOwner.trim()) throw Error("未指定模拟店主");
  return (identity, event) => {
    if (identity !== trustedOwner) return {denied:true};
    if (event?.action === "access") return {owner:true};
    if (event?.action === "overview") return {demo:true,orders:orders.map(row=>({...row}))};
    return {denied:true};
  };
}

// Contract test target for the future private event function. Never included in the phone.
export function ownerHandler(config, cloud, owner) {
  if (!/^[a-f0-9]{64}$/.test(owner) || typeof owner!=="string") throw Error("缺少指定店主");
  const read = ownerDesk(owner);
  return (event, context) => {
    try { return read(caller(config, cloud, context), event); }
    catch { return {denied:true}; }
  };
}
