// These two functions are packaged separately. No generic proxy or live operation.
function payHandler(start,env) {
  return async (req,res)=>{
    const active=()=>Date.now()>=start && Date.now()<start+7200000;
    function send(status,body){
      res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
      res.end(JSON.stringify(body));
    }
    if(!active())return send(410,{expired:true});
    if(req.method!=="POST")return send(405,{denied:true});
    let data;
    try{
      const chunks=[];
      let length=0;
      for await(const chunk of req){
        length+=chunk.length;
        if(length>1024)return send(413,{denied:true});
        chunks.push(chunk);
      }
      data=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }catch{return send(400,{denied:true});}
    if(!active())return send(410,{expired:true});
    // CloudBase's Node adapter adds envName to the JSON body. It is not an identity proof.
    if(data && Object.hasOwn(data,"envName")){
      if(!env || data.envName!==env)return send(400,{denied:true});
      delete data.envName;
    }
    if(!data || Object.keys(data).sort().join(",")!=="amount,batch,currency,order,probe" ||
      data.batch!==start || data.currency!=="CNY" || data.order!=="mock-cat-02" ||
      typeof data.probe!=="string" || !/^[a-f0-9]{32}$/.test(data.probe) ||
      ![8800,8799].includes(data.amount))return send(400,{denied:true});
    // The fixed simulated price is independent of the caller's proposed total.
    send(200,{simulation:true,batch:start,probe:data.probe,order:data.order,
      status:data.amount===8800?"MATCH":"AMOUNT_REJECTED"});
  };
}

function orderHandler(start,call) {
  return async event=>{
    const active=()=>Date.now()>=start && Date.now()<start+7200000;
    if(!active())return {expired:true};
    if(!event || Object.keys(event).sort().join(",")!=="batch,op" || event.batch!==start ||
      !["quote","mismatch"].includes(event.op))return {denied:true};
    const probe=require("node:crypto").randomBytes(16).toString("hex");
    const amount=2*4900-1000;
    const mismatch=event.op==="mismatch";
    let reply;
    try{
      const packet=await call({name:"checkoutP5BridgePay",method:"POST",header:{"X-Tcb-Webfn":"true"},
        data:{order:"mock-cat-02",batch:start,probe,currency:"CNY",amount:mismatch?amount-1:amount}});
      if(packet?.code)throw packet;
      reply=typeof packet?.result==="string"?JSON.parse(packet.result):packet?.result;
    }catch(e){
      const allowed=["EXCEED_AUTHORITY","ACTION_FORBIDDEN","PERMISSION_DENIED","FUNCTIONS_PERMISSION_DENIED",
        "MODULE_NOT_FOUND","INVALID_PARAM","INVALID_PARAMS","FUNCTION_NOT_FOUND","ETIMEDOUT","ECONNRESET"];
      return {unconfirmed:true,reason:allowed.includes(e?.code)?e.code:"transport"};
    }
    if(!active())return {expired:true};
    if(!reply || reply.simulation!==true || reply.batch!==start || reply.order!=="mock-cat-02" ||
      reply.probe!==probe || reply.status!==(mismatch?"AMOUNT_REJECTED":"MATCH"))
      return {unconfirmed:true,reason:"response"};
    return {simulation:true,status:reply.status};
  };
}
module.exports={orderHandler,payHandler};
