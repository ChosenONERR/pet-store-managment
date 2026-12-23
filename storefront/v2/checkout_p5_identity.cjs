// One owner, one synthetic basket, one two-hour window. No merchant dependency.
const {createHash,randomBytes}=require("node:crypto");
const {caller}=require("./shelf_caller.cjs");
const table="checkout_p5_identity04", payName="checkoutP5IdentityPay04";
const denied={denied:true},retry={retry:true},ttl=7200000;
const digest=s=>createHash("sha256").update(s).digest("hex");
const hex=s=>typeof s==="string" && /^[a-f0-9]{32}$/.test(s);
const fields=(v,names)=>v && typeof v==="object" && Object.keys(v).sort().join(",")===names;
const active=(p,now)=>Number.isSafeInteger(p.start)&&p.start<=now&&now<p.start+ttl;
const merchant={appid:"fake-app",mchid:"fake-shop"};
function shop(p,buyer,now){
  const end=p.start+ttl;
  const product={id:"cat",name:"鲜鸡肉全价猫粮",spec:"1.5kg",code:"9002",
    originalPrice:60,discountPrice:49,inStock:true,quantity:2};
  return {...merchant,now,maxAge:ttl,maxDue:8800,
    catalog:()=>({approved:true,at:p.start,revision:p.batch,find:()=>product}),
    grants:[{id:"trial",openid:buyer,terms:{type:"minus",min:8000,value:1000,cap:0,
      limit:1,per:1,stack:false,show:true,start:p.start,end,useStart:p.start,useEnd:end}}]};
}
function record(col,p,now){
  const key={_id:p.batch,start:p.start};
  return {
    async read(){
      if(!active(p,now()))throw Error();
      const row=(await col.where(key).get()).data[0];
      if(!active(p,now())||!Number.isSafeInteger(row?.rev))throw Error();
      return row;
    },
    async set(row,values){
      if(!active(p,now()))return false;
      const result=await col.where({...key,rev:row.rev,phase:row.phase})
        .update({data:{...values,rev:row.rev+1}});
      return result.stats.updated===1&&active(p,now());
    }
  };
}
function locked(row,buyer){
  const book=JSON.parse(row.book);
  const [[id,order]]=book.orders;
  if(book.orders.length!==1 || !hex(id)||row.id!==id||order.out_trade_no!==id||
    row.buyer!==buyer||order.openid!==buyer||order.appid!==merchant.appid||order.mchid!==merchant.mchid||
    order.due!==8800||order.bill.due!==8800||order.currency!=="CNY"||order.review||
    book.occupied.length!==1||new Map(book.occupied).get("trial")!==id||
    order.status!==(row.phase===3?"paid":"pending"))throw Error();
  return {book,order};
}
function payment(row,buyer){
  const result=JSON.parse(row.result);
  if(result.out_trade_no!==row.id||result.payer?.openid!==buyer||!hex(result.transaction_id)||
    result.trade_state!=="SUCCESS"||result.trade_type!=="JSAPI"||
    result.appid!==merchant.appid||result.mchid!==merchant.mchid||
    result.amount?.total!==8800||result.amount.payer_total!==8800||
    result.amount.currency!=="CNY"||result.amount.payer_currency!=="CNY")throw Error();
  return result;
}
// A private SDK call must also match the short-lived, single-use request
// committed by the order function. The buyer digest alone is not authorization.
async function provider(p,event,db,now){
  if(!fields(event,"buyer,id,nonce,op,rev")||!hex(event.nonce)||!hex(event.id)||
    !["simulate","query"].includes(event.op))return denied;
  const row=await db.read();
  const {buyer,nonce,op,id}=event;
  if(row.phase!==(op==="simulate"?1:2)||row.rev!==event.rev||id!==row.id||
    row.buyer!==buyer||row.challenge!==digest(nonce)||!(now()<row.expires))return denied;
  const {order}=locked(row,buyer);
  const clear={challenge:"",expires:0};
  if(op==="query"){
    const result=payment(row,buyer);
    return await db.set(row,clear)?{nonce,result}:retry;
  }
  if(now()>=order.until || row.result)return denied;
  const result={...merchant,out_trade_no:id,transaction_id:randomBytes(16).toString("hex"),
    trade_state:"SUCCESS",trade_type:"JSAPI",payer:{openid:order.openid},
    amount:{total:order.due,payer_total:order.due,currency:"CNY",payer_currency:"CNY"}};
  return await db.set(row,{...clear,phase:2,result:JSON.stringify(result)})?{nonce,accepted:true}:retry;
}
async function customer(p,event,buyer,db,call,now){
  const {orderRehearsal}=await import("./checkout_p5_orders.mjs");
  const config=shop(p,buyer,now);
  let row=await db.read();
  if(row.phase===0){
    if(event.op==="status")return {state:"ready"};
    const api=orderRehearsal(config);
    const draft=api.preview(buyer,[{id:"cat",qty:2}]);
    const {order}=api.submit(buyer,draft.key);
    if(order.bill.due!==8800 || !await db.set(row,{phase:1,id:order.id,buyer,
      book:JSON.stringify(api.snapshotState())}))return retry;
    row=await db.read();
  }
  if(row.buyer!==buyer)return denied;
  const {book,order}=locked(row,buyer);
  if(row.phase===1 && now()>=order.until)return {state:"expired"};
  if(row.phase===1 && event.op==="status")return row.expires>now()?retry:{state:"reserved"};
  if(row.phase===1||row.phase===2){
    if(row.expires>now())return retry;
    const nonce=randomBytes(16).toString("hex"),op=row.phase===1?"simulate":"query";
    if(!await db.set(row,{challenge:digest(nonce),expires:Math.min(p.start+ttl,now()+15000)}))return retry;
    if(!active(p,now()))return denied;
    const answer=await call({buyer,id:row.id,op,nonce,rev:row.rev+1});
    if(!active(p,now())||answer?.nonce!==nonce)return retry;
    const after=await db.read();
    if(after.rev!==row.rev+2||after.phase!==2||after.challenge||after.book!==row.book||
      after.id!==row.id||after.buyer!==buyer)return retry;
    if(op==="simulate"){
      if(answer.accepted!==true)return retry;
      if(p.dropReceipt===true){
        payment(after,buyer);
        // Suppress only the simulation acknowledgement, never the verified query.
        if(await db.set(after,{dropped:true}))console.info("P5I_RECEIPT_WITHHELD");
        return retry;
      }
      return {state:"confirming"};
    }
    const result=payment(after,buyer);
    if(!require("node:util").isDeepStrictEqual(result,answer.result))return retry;
    const api=orderRehearsal({...config,snapshot:book});
    if(api.applyVerifiedQuery(row.id,result).action!=="pay_and_redeem")return retry;
    if(!await db.set(after,{phase:3,book:JSON.stringify(api.snapshotState())}))return retry;
    row=await db.read();
  }
  if(row.phase!==3)return retry;
  const saved=locked(row,buyer);
  if(saved.order.transaction_id!==payment(row,buyer).transaction_id)return retry;
  const view=orderRehearsal({...config,snapshot:saved.book}).status(buyer,row.id);
  if(view.status!=="paid"||!view.receipt||saved.book.transactions.length!==1)return retry;
  return {state:"confirmed",simulation:true,amount:view.receipt.amount,at:view.receipt.confirmedAt};
}
async function run(p,event,cloud,context,now=Date.now,log=()=>{}){
  const reject=stage=>{log(stage);return denied;};
  try{
    if(!active(p,now()))return {state:"expired"};
    if(!hex(p.batch)||!event||typeof event!=="object"||Array.isArray(event))return denied;
    // Project business inputs instead of treating the whole SDK envelope as the request.
    if(["amount","total","payer","openid","owner","price","due","dropReceipt","dropped"].some(k=>Object.hasOwn(event,k)))
      return reject("P5I_INPUT");
    if(p.role==="pay"){
      const {buyer,id,nonce,op,rev}=event;
      const data={buyer,id,nonce,op,rev};
      return await provider(p,data,record(cloud.database().collection(table),p,now),now);
    }
    if(p.role!=="order"||!["pay","status"].includes(event.op)||
       ["buyer","id","nonce","rev"].some(k=>Object.hasOwn(event,k)))return reject("P5I_OPERATION");
    if(event.batch!==p.batch)return reject("P5I_BATCH");
    if(Object.keys(event).some(k=>!["batch","op","userInfo"].includes(k)))log("P5I_ENVELOPE");
    const data={op:event.op};
    const wx=cloud.getWXContext();
    if(!wx?.OPENID||!wx.APPID)return reject("P5I_CONTEXT");
    if(!p.env||wx.ENV!==p.env)return reject("P5I_ENV");
    if(!p.owner||wx.APPID!==p.appid||(wx.FROM_APPID&&wx.FROM_APPID!==p.appid))return reject("P5I_APP");
    const subject=caller({...p,access:"members",members:[p.owner]},{getWXContext:()=>wx},context);
    if(!subject)return reject(digest([p.appid,p.env,wx.OPENID].join(":"))===p.owner?
      "P5I_INVOCATION":"P5I_MEMBER");
    const db=record(cloud.database().collection(table),p,now);
    const reply=await customer(p,data,digest(p.batch+":"+subject),db,async request=>{
      const out=await cloud.callFunction({name:payName,data:request});
      return out.result;
    },now);
    return active(p,now())?reply:{state:"expired"};
  }catch{return retry;}
}
exports.run=run;
exports.main=async(event,context)=>{
  const p=require("./policy.json");
  if(!active(p,Date.now()))return {state:"expired"};
  const cloud=require("wx-server-sdk");
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
  return run(p,event,cloud,context,Date.now,stage=>console.info(stage));
};
