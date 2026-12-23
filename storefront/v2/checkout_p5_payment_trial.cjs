// Isolated, synthetic scenario. No real identities, HTTP, credentials or payment SDK.
const assert=require("node:assert/strict");
const {generateKeyPairSync,randomBytes,createHash,createCipheriv,sign,verify}=require("node:crypto");
const steps=["prepare","interrupt","submit","offline","resume","notice","lost","recover","duplicate"];
const table="checkout_p5_trial02", ttl=7200000;
const denied={denied:true};
const processMarker=randomBytes(8).toString("hex");
let pair;
const hash=value=>createHash("sha256").update(value).digest("hex");
const buyer="synthetic", appid="fake-app", mchid="fake-shop";

function harness(cfg,state,op,rehearsal) {
  // The fixture clock advances one minute per step for backoff. The two-hour
  // cutoff and reservation checks always use the real host clock instead.
  const time=cfg.start+steps.indexOf(op)*60000;
  const item={id:"cat",code:"9002",name:"模拟猫粮",spec:"1.5kg",quantity:10,inStock:true,
    originalPrice:60,discountPrice:49};
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
    start:cfg.start,end:cfg.start+ttl,useStart:cfg.start,useEnd:cfg.start+ttl};
  const shop={appid,mchid,maxDue:10000,maxAge:ttl,grants:[{id:"ticket",openid:buyer,terms}],
    catalog:()=>({approved:true,revision:"mock",at:cfg.start,find:id=>id===item.id?item:null})};
  pair??=generateKeyPairSync("rsa",{modulusLength:2048});
  const platform={publicKey:pair.publicKey,serial:"TEST",apiV3Key:randomBytes(32)};
  function signed(data) {
    const raw=Buffer.from(JSON.stringify(data)),stamp=String(Math.floor(time/1000));
    const nonce=randomBytes(12).toString("hex");
    const message=Buffer.from([stamp,nonce,raw.toString(),""].join("\n"));
    return {status:200,raw,headers:{"Wechatpay-Serial":"TEST","Wechatpay-Nonce":nonce,
      "Wechatpay-Timestamp":stamp,"Wechatpay-Signature":sign("RSA-SHA256",message,pair.privateKey).toString("base64")}};
  }
  const success={appid,mchid,out_trade_no:state.id,trade_type:"JSAPI",trade_state:"SUCCESS",
    transaction_id:"demo-transaction",payer:{openid:buyer},
    amount:{total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"}};
  function notice(){
    const nonce=randomBytes(6).toString("hex");
    const cipher=createCipheriv("aes-256-gcm",platform.apiV3Key,nonce);
    cipher.setAAD(Buffer.from("transaction"));
    const ciphertext=Buffer.concat([cipher.update(JSON.stringify(success)),cipher.final(),cipher.getAuthTag()]);
    return signed({event_type:"TRANSACTION.SUCCESS",resource_type:"encrypt-resource",
      resource:{algorithm:"AEAD_AES_256_GCM",original_type:"transaction",nonce,
        associated_data:"transaction",ciphertext:ciphertext.toString("base64")}});
  }
  const calls=[];
  function exchange(kind,body) {
    calls.push(kind);
    if(kind==="prepay"){
      // Only the virtual merchant ledger is updated. The first response is lost.
      if(op==="interrupt"){
        // Capture the reserved order and attempted flag, not the transport result.
        state.snapshot=api.checkpoint();
        state.request=hash(JSON.stringify(body));
        state.id=body.out_trade_no;
        state.created=1;
        throw Error("lost mock response");
      }
      if(op==="resume" && state.request===hash(JSON.stringify(body)))
        return signed({prepay_id:"fictional_session"});
    }
    if(kind==="query" && body.out_trade_no===state.id && body.mchid===mchid){
      if(op==="resume")return signed({appid,mchid,out_trade_no:state.id,trade_state:"NOTPAY"});
      if(op==="recover")return signed(success);
    }
    throw Error("mock offline");
  }
  const api=rehearsal({shop,platform,testKey:pair.privateKey,exchange,enabled:()=>true,
    now:()=>time,snapshot:state.snapshot});
  const policy={appid,env:"mock",access:"members",members:[hash([appid,"mock",buyer].join(":"))]};
  const wx={APPID:appid,OPENID:buyer,ENV:"mock"};
  const send=(event,who=buyer)=>api.dispatch(policy,{getWXContext:()=>wx},
    {environment:{WX_OPENID:who,WX_APPID:appid}},event);
  return {api,send,notice,calls};
}

async function step(cfg,state,op,rehearsal){
  const {api,send,notice,calls}=harness(cfg,state,op,rehearsal);
  const status=()=>send({action:"status",id:state.id});
  switch(op){
    case "prepare": {
      const event={action:"preview",lines:[{id:"cat",qty:2}]};
      assert.deepEqual(await send(event,"stranger"),denied);
      assert.deepEqual(await send({...event,amount:1}),denied);
      const preview=await send(event);
      assert.equal(preview.bill.due,8800);
      state.key=preview.key;
      break;
    }
    case "interrupt": {
      const response=await send({action:"submit",key:state.key});
      assert.equal(response.order.id,state.id);
      assert.equal(response.order.id,state.snapshot.book.drafts[0][1].merchantRef);
      assert.equal(response.launch,undefined);
      assert.deepEqual(calls,["prepay"]);
      break;
    }
    case "submit": {
      const result=await send({action:"submit",key:state.key});
      assert.equal(result.order.id,state.id);
      assert.equal(result.launch,undefined);
      assert.deepEqual(calls,[]);
      break;
    }
    case "offline":
    case "resume": {
      const result=await send({action:"resume",id:state.id});
      assert.equal(result.order.status,"pending");
      if(op==="offline"){
        assert.equal(result.launch,undefined);
        assert.deepEqual(calls,["query"]);
      }else{
        assert.deepEqual(calls,["query","prepay"]);
        const p=result.launch;
        assert.equal(p.package,"prepay_id=fictional_session");
        const raw=[appid,p.timeStamp,p.nonceStr,p.package,""].join("\n");
        assert(verify("RSA-SHA256",Buffer.from(raw),pair.publicKey,Buffer.from(p.paySign,"base64")));
      }
      break;
    }
    case "notice": {
      const packet=notice();
      assert.equal(api.notify({...packet,raw:Buffer.concat([packet.raw,Buffer.from(" ")])}),false);
      assert.equal(api.notify(packet),true);
      assert.equal(api.notify(packet),true);
      assert.equal((await status()).status,"pending");
      assert.deepEqual(calls,[]);
      break;
    }
    case "lost":
    case "recover":
      await api.recover();
      assert.deepEqual(calls,["query"]);
      assert.equal((await status()).status,op==="lost"?"pending":"paid");
      break;
    case "duplicate":
      assert.equal(api.notify(notice()),true);
      await api.recover();
      assert.equal((await send({action:"submit",key:state.key})).order.status,"paid");
      assert.deepEqual(calls,[]);
      break;
    default: throw Error("invalid step");
  }
  // Discard the interrupted worker's state after it called the mock merchant.
  if(op!=="interrupt")state.snapshot=api.checkpoint();
  for(const [,session] of state.snapshot.sessions)delete session.prepay;
  if(!state.workers.includes(processMarker))state.workers.push(processMarker);
}

function audit(state){
  const {book,sessions}=state.snapshot;
  assert.equal(book.orders.length,1);
  const [[id,row]]=book.orders;
  assert(id===state.id && row.status==="paid" && row.due===8800 && state.created===1);
  assert.deepEqual(book.transactions,[["demo-transaction",id]]);
  assert.deepEqual(book.occupied,[["ticket",id]]);
  assert(sessions.length===1 && sessions[0][1].next===null);
  return {simulated:true,orders:1,paid:1,redeemed:1,due:8800,workers:state.workers.length};
}

exports.run=async(cfg,event,getCollection,rehearsal,now=Date.now)=>{
  const {batch,start}=cfg, deadline=start+ttl;
  const active=()=>Number.isSafeInteger(start)&&start>0&&now()>=start&&now()<deadline;
  const op=event?.op;
  if(!active()||!/^[a-f0-9]{32}$/.test(batch)||event?.batch!==batch||
     Object.keys(event).sort().join(",")!=="batch,op"||!(steps.includes(op)||op==="audit"))return denied;
  const col=getCollection(table);
  const row=(await col.where({_id:batch}).get()).data[0];
  if(!active()||row?.start!==start||!Number.isSafeInteger(row.leaseUntil))return denied;
  const {rev,leaseUntil}=row, state=JSON.parse(row.payload);
  if(!Number.isSafeInteger(rev)||rev!==state.done.length||
     state.done.some((s,i)=>steps[i]!==s))return denied;
  if(op==="audit")return rev===steps.length?{...audit(state),rev}:denied;
  if(state.done.includes(op))return {simulated:true,replay:true,rev};
  if(steps[rev]!==op)return denied;
  const busy={busy:true};
  if(leaseUntil>now())return busy;
  // Claim BEFORE running the simulated transport, not after creating the order.
  // A failed worker loses its write fence when a later invocation takes over.
  const until=Math.min(deadline,now()+30000);
  if(!active())return denied;
  const update=(lock,data)=>col.where({_id:batch,start,rev,leaseUntil:lock}).update({data});
  if((await update(leaseUntil,{leaseUntil:until})).stats.updated!==1)return busy;
  if(!active()||now()>=until)return denied;
  await step(cfg,state,op,rehearsal);
  state.done.push(op);
  const payload=JSON.stringify(state);
  if(Buffer.byteLength(payload)>80000||!active()||now()>=until)return denied;
  if((await update(until,{leaseUntil:0,rev:rev+1,payload})).stats.updated!==1)return busy;
  return {simulated:true,rev:rev+1};
};

exports.main=async event=>{
  try{
    const cfg=require("./policy.json");
    if(event?.batch!==cfg.batch||Date.now()>=cfg.start+ttl)return denied;
    const {paymentRehearsal}=await import("./checkout_p5_payment.mjs");
    return await exports.run(cfg,event,name=>{
      const cloud=require("wx-server-sdk");
      cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
      return cloud.database().collection(name);
    },paymentRehearsal);
  }catch{return {unavailable:true};}
};
