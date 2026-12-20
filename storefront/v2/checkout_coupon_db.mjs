import {tcb} from "./shelf_private.mjs";
import {operate} from "./checkout_coupon_store.mjs";
export async function db(cfg,command,type="COMMAND"){
  return execute(cfg,table,command,type);
}
const table="checkout_p3_coupon01";
export async function execute(cfg,table,command,type="COMMAND"){
  if(!["checkout_p3_coupon01","checkout_p4_trial01","checkout_p4_trial02"].includes(table))throw Error();
  const data=JSON.stringify([{TableName:table,CommandType:type,Command:JSON.stringify(command)}]);
  if(/[&|<>%^!\r\n]/.test(data))throw Error();
  const arg=data.replace(/(\\*)"/g,(_,slashes)=>slashes+slashes+'\\"');
  return tcb(cfg,'db nosql execute --command "'+arg+'"');
}
export function trialCoupons(cfg,expires){
  return async (request,now)=>{
    const row=(await db(cfg,{find:table,filter:{_id:"trial"}},"QUERY")).results[0][0];
    const state=row?JSON.parse(Buffer.from(row.payload,"base64").toString()):{items:[],version:0};
    const [status,out]=operate({read:()=>state,save:()=>state.version+1},request,now);
    if(status!==200||request.action==="list")return [status,{...out,trial:true}];
    const payload=Buffer.from(JSON.stringify(out)).toString("base64");
    if(payload.length>5800||Date.now()>=expires)return [400,{error:"已达验收容量或时间限制"}];
    const change={q:{_id:"trial",rev:String(state.version)},u:{$set:{payload,rev:String(out.version)}},upsert:!row};
    const result=(await db(cfg,{update:table,updates:[change]},"UPDATE")).results[0][0];
    if(!Object.values(Object(result.n)).some(x=>Number(x)===1)&&result.n!==1)return [409,{error:"请重新载入核对状态"}];
    return [200,{...out,trial:true}];
  };
}
