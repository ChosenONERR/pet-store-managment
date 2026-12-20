// Two-person, time-limited test only. One conditional document write covers orders and voucher holds.
const {randomInt,createHash}=require("node:crypto");
const {caller}=require("./shelf_caller.cjs");
const {rehearsal}=require("./checkout_p4");
const denied={denied:true};
const actions=new Set(["invite","inspect","load","renew","withdraw","preview","submit","cancel","simulate","history"]);
const code=()=>String(randomInt(1000000)).padStart(6,"0");
const phrase=()=>["橘猫","柴犬","布偶","柯基"][randomInt(4)]+" "+randomInt(1000,10000);

function step(cfg,state,actor,event,time,sample,rules){
  const admin=actor===cfg.owner;
  const fingerprint=createHash("sha256").update((cfg.identityBatch||cfg.batch)+actor).digest("hex");
  const guest=!admin&&state.guest===fingerprint;
  const {action}=event;
  const receipt=state.applicants.find(a=>a.key===fingerprint);
  if(action==="access")return {owner:admin,customer:guest,closed:!!state.guest,
    ...(admin?{applications:state.applicants.map(a=>a.phrase)}:{phrase:receipt?.phrase||""})};
  if(action==="register"&&!admin&&!state.guest){
    if(receipt)return {phrase:receipt.phrase};
    if(state.applicants.length>=16)return denied;
    let label=phrase();
    while(state.applicants.some(a=>a.phrase===label))label=phrase();
    state.applicants.push({key:fingerprint,phrase:label});
    return {phrase:label};
  }
  if(action==="approve"&&admin&&!state.guest){
    const match=state.applicants.find(a=>a.phrase===event.phrase);
    if(!match)return denied;
    state.guest=match.key;
    state.applicants=[];
    return {approved:true};
  }
  if(!admin&&!guest)return denied;
  const identity=admin?"shop":"A";
  const session=rehearsal({owner:"shop",wallet:()=>state.offers,now:()=>time,
    catalog:()=>({at:cfg.start,revision:cfg.batch,find:sample.find}),quote:rules.quote,cents:rules.cents,
    newCode:code,state:state.book});
  if(action==="overview")return admin?{demo:true,orders:session.handle(identity,{action:"history"}).orders}:denied;
  if(action==="wallet"||action==="take"){
    if(admin)return {items:[],version:state.rev};
    if(action==="take"){
      const offer=state.offers.find(c=>c.id===event.id);
      if(!offer?.show)return denied;
      const error=rules.claim(offer,identity,time);
      if(error)return {error};
    }
    return {items:state.offers.map(c=>({...c,reserved:session.held(identity,c.id)})),version:state.rev+(action==="take"?1:0)};
  }
  if(!actions.has(action))return denied;
  if(action==="invite"){
    if(!admin||typeof event.request!=="string"||!/^[a-z0-9]{6,24}$/.test(event.request))return denied;
    const prior=state.requests.find(r=>r.key===event.request);
    if(prior)return prior.answer;
  }
  const request=event.request;
  if(action==="invite"||action==="preview"){
    if(event.link!==undefined||!Array.isArray(event.lines)||event.lines.length>100)return denied;
    event={action,lines:event.lines.map(r=>({id:r?.id,qty:r?.qty}))};
  }
  const answer=session.handle(identity,event);
  if(action==="invite")state.requests.push({key:request,answer});
  state.book=session.snapshotState();
  return answer;
}

exports.run=async(cfg,cloud,context,event,sample,rules,now=Date.now)=>{
  const active=()=>Number.isSafeInteger(cfg.start)&&now()>=cfg.start&&now()<cfg.start+7200000;
  if(!active()||!event||!/^[a-f0-9]{32}$/.test(cfg.batch)||!/^[a-f0-9]{64}$/.test(cfg.owner))return denied;
  const actor=caller({...cfg,access:"customers"},cloud,context);
  if(!actor)return denied;
  const col=cloud.database().collection("checkout_p4_trial02");
  for(let attempt=0;attempt<4;attempt++){
    const row=(await col.where({_id:cfg.batch}).get()).data[0];
    if(!row||!active())return denied;
    const state=JSON.parse(row.payload);
    if(cfg.guest&&(state.guest!==cfg.guest||(actor!==cfg.owner&&createHash("sha256").update(cfg.identityBatch+actor).digest("hex")!==cfg.guest)))return denied;
    if(!Number.isSafeInteger(state.rev)||state.rev!==row.rev)return denied;
    let result;
    try{result=step(cfg,state,actor,event,now(),sample,rules);}
    catch(e){
      if(/^[\u4e00-\u9fff，。]+$/.test(e.message))return {error:e.message};
      return {unavailable:true};
    }
    if(!active())return denied;
    if(result.denied||(result.error&&!["inspect","load"].includes(event.action))||["access","wallet","overview","history"].includes(event.action))return result;
    const rev=++state.rev;
    const payload=JSON.stringify(state);
    if(Buffer.byteLength(payload)>320000)return {error:"本批模拟验收已满"};
    const saved=await col.where({_id:cfg.batch,rev:row.rev}).update({data:{rev,payload}});
    if(saved.stats.updated===1)return result;
  }
  return {error:"状态已变化，请重试"};
};
exports.main=async(event,context)=>{
  try{
    for(const name of ["WritableStream","ReadableStream","TransformStream"])
      if(!globalThis[name])globalThis[name]=require("node:stream/web")[name];
    const cloud=require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.run(require("./policy.json"),cloud,context,event,require("./sample"),await import("./checkout_coupons.mjs"));
  }catch{return {unavailable:true};}
};
