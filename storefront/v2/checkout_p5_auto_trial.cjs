const hash=(...x)=>require("crypto").createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,32);
exports.main=async event=>{
 const cloud=require("wx-server-sdk"),{env,start,names}=require("./policy.json");
 cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
 const wx=cloud.getWXContext(),now=Date.now();
 if(wx.OPENID||wx.APPID||(wx.ENV||process.env.TCB_ENV||process.env.SCF_NAMESPACE)!==env||
   now<start||now>=start+7170000||event.Type!=="Timer"||!names.includes(event.TriggerName))return {denied:true};
 const collection="checkout_p5_cart_auto01",appid="wx0000000000000000",mchid="0000000000";
 const db=cloud.database({throwOnNotFound:false}),col=db.collection(collection);
 const members=["timeout","missed","offline"].map(x=>hash(x).repeat(2));
 const ids=members.map(x=>hash(x)),scopes=members.map(x=>hash(appid,mchid,env,x));
 const ref=(i,k,key)=>hash(k,scopes[i],key);
 const first=await db.runTransaction(async tx=>{
   const c=tx.collection(collection),marker=c.doc("init"),old=(await marker.get()).data;
   if(old)return old.at;
   for(const [i,user] of members.entries()){
     const id=ids[i],slot=hash(id),key=hash(slot);
     const put=(kind,k,value)=>c.doc(ref(i,kind,k)).set({data:{kind,key:k,scope:scopes[i],value}});
     const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,start,end:start+7200000,useStart:start,useEnd:start+7200000};
     await put("wallet",user,[{owner:user,id:"trial",terms,status:"held",orderId:id}]);
     await put("draft",key,{slot,orderId:id});
     await put("order",id,{appid,mchid,openid:user,out_trade_no:id,slot,checkoutKey:key,status:"pending",
       createdAt:now-901000,until:now-1000,attempted:true,next:now,due:8800,currency:"CNY",
       bill:{original:9800,subtotal:9800,due:8800,lines:[],discounts:[{id:"trial",saved:1000,label:"trial"}]}});
   }
   await marker.set({data:{at:now}});
   return now;
 });
 const {cartOrderService}=await import("./checkout_p5_cart_order.mjs");
 const log=[];
 const service=cartOrderService({policy:{collection,env,appid,mchid,members,access:"members",maxAge:7200000,maxDue:9800,
   updatedAt:start,revision:"0".repeat(64)},cloud,readCatalog:async()=>{throw Error()},payment:{ids,members,first,log}});
 const summary=await service.tick();
 const states=[];
 for(const [i,u] of members.entries()){
   const read=async(k,key)=>(await col.doc(ref(i,k,key)).get()).data.value;
   const o=await read("order",ids[i]),[w]=await read("wallet",u);
   states.push([o.status,w.status,o.attempts,!!o.confirmation].join("/"));
 }
 await col.doc("beat"+now).set({data:{kind:"beat",at:now,states,log,summary}});
 return summary;
};
