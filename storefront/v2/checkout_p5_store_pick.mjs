import {randomInt,randomUUID} from "node:crypto";
import {cloudCatalog,sha} from "./cloud_catalog.mjs";
import unit from "./checkout_unit.js";

const denied={denied:true};
const expired={error:"选购码无效、已过期或已领取"};
const lifetime=30*60000;

export function selectionCatalog(raw,revision){
  if(sha(raw)!==revision)throw Error("货架版本不一致");
  const doc=JSON.parse(raw);
  cloudCatalog(doc);
  return new Map(doc.rows.map(({id,name,spec,code,originalPrice,discountPrice,minimum,quantity,stripsPerBox})=>
    [id,{id,name,spec,code,originalPrice,discountPrice,minimum,quantity,stripsPerBox,
      inStock:quantity>0,shortStock:quantity<(minimum||1)}]));
}

// An invitation only transfers quantities; payment still uses a fresh server quote.
export async function assist({cloud,policy,now=Date.now,readCatalog},actor,{op,fields}){
  const {shopOwner,appid,env,mchid,collection,revision,updatedAt,maxAge}=policy;
  const owner=actor===shopOwner;
  if(!fields||typeof fields!=="object"||Array.isArray(fields)||
    !(owner?["access","history","invite","withdraw","renew"]:["inspect","load"]).includes(op))return denied;
  const {code,link,request,lines}=fields;
  if(!owner&&(typeof code!=="string"||!/^\d{6}$/.test(code)))return denied;
  if(op==="invite"&&(typeof request!=="string"||!/^[a-z0-9]{6,24}$/.test(request)||
    !Array.isArray(lines)||!lines.length||lines.length>100||new Set(lines.map(l=>l?.id)).size!==lines.length))return denied;
  if(!Number.isSafeInteger(updatedAt)||!Number.isSafeInteger(maxAge)||maxAge<=0||
    updatedAt>now()||now()-updatedAt>=Math.min(maxAge,30*3600000))return {error:"货架待更新，请联系店主"};
  const goods=selectionCatalog(await readCatalog("cloud://"+env+"/shelf/catalog/"+revision+".json"),revision);
  if(op==="access")return {owner:true,products:[...goods.values()]};
  const key=sha(JSON.stringify(["shop-pick",appid,env,mchid])).slice(0,32);
  return cloud.database({throwOnNotFound:false}).runTransaction(async tx=>{
    const doc=tx.collection(collection).doc(key);
    const {data}=await doc.get();
    if(data!==null&&data?.kind!=="shop-pick")return denied;
    const time=now();
    const links=(data?.links||[]).filter(v=>v.until>time&&v.revision===revision);
    const attempts=(data?.attempts||[]).filter(v=>v.until>time);
    async function save(answer){
      const state={kind:"shop-pick",links,attempts};
      if(Buffer.byteLength(JSON.stringify(state))>400000)return {error:"选购码繁忙，请稍后重试"};
      await doc.set({data:state});
      return answer;
    }
    if(!owner){
      let counter=attempts.find(v=>v.actor===actor);
      if(counter?.count>=5)return {error:"尝试次数过多，请稍后再试"};
      const match=links.find(v=>v.code===code&&!v.closed&&(!v.buyer||v.buyer===actor));
      if(!match){
        if(!counter){
          if(attempts.length>=250)return expired;
          counter={actor,count:0,until:time+60000};
          attempts.push(counter);
        }
        counter.count++;
        return save(expired);
      }
      const count=match.lines.reduce((sum,v)=>sum+v.qty,0);
      if(op==="inspect")return {count};
      match.buyer=actor;
      return save({count,lines:match.lines});
    }
    if(op==="history")return {links:links.filter(v=>!v.closed).reverse().map(v=>({
      link:v.link,claimed:!!v.buyer,code:v.buyer?"":v.code,until:v.until,goods:{lines:v.lines}
    }))};
    let selected=lines;
    if(op==="invite"){
      const previous=links.find(v=>v.request===request);
      if(previous)return previous.closed||previous.buyer?expired:{code:previous.code};
    }else{
      const old=links.find(v=>v.link===link&&!v.closed&&!v.buyer);
      if(!old)return expired;
      old.closed=true;
      if(op==="withdraw")return save({closed:true});
      selected=old.lines;
    }
    const items=[];
    for(const {id,qty} of selected){
      const p=goods.get(id);
      const price=Math.round((p?.discountPrice??p?.originalPrice)*100);
      if(!p||!Number.isSafeInteger(qty)||qty<(p.minimum||1)||qty>Math.min(p.quantity,9999)||
        !Number.isSafeInteger(price)||price<=0)return {error:"商品状态已变化，请重新选购"};
      items.push({id,qty,price,name:p.name,spec:p.spec||"",unit:unit(p)});
    }
    let next;
    do{next=String(randomInt(1000000)).padStart(6,"0");}while(links.some(v=>v.code===next));
    links.push({link:randomUUID(),request:op==="invite"?request:null,revision,lines:items,code:next,until:time+lifetime});
    return save({code:next});
  });
}
