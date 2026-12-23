// Only the handler goes into the HTTP package. No user data, storage or downstream services.
function respond(req,res,start){
  const now=Date.now();
  const active=Number.isSafeInteger(start)&&start<=now&&now<start+7200000;
  // SDK and management transports can forward different request paths.
  const status=!active?410:req.method==="POST"?200:404;
  res.writeHead(status,{"Content-Type":"application/json","Cache-Control":"no-store"});
  res.end(JSON.stringify(status===200?{trial:"p5-access",start}:{status}));
}

function verdict(reply,start,info={}){
  let body=reply.data;
  if(typeof body==="string"){
    try{body=JSON.parse(body);}catch{/* Plain text may be an error code. */}
  }
  if(body&&body.trial==="p5-access"&&body.start===start)return "direct";
  const status=Number(reply.statusCode);
  if(status===410||Date.now()>=start+7200000||Date.now()<start)return "expired";
  // Never pass arbitrary response text or headers to the view.
  info.format=!body?"空":typeof body==="string"?"文本":typeof body==="object"&&!Array.isArray(body)?"对象":"其他";
  const values=[];
  const collect=obj=>{
    if(!obj||typeof obj!=="object")return;
    for(const key of Object.keys(obj)){
      if(/^(code|err_?code|error_?code|error)$/i.test(key)&&typeof obj[key]==="string")
        values.push(obj[key].trim());
    }
  };
  for(const part of [reply,body]){
    collect(part);
    if(part){collect(part.error);collect(part.Error);}
  }
  if(typeof body==="string")values.push(body.trim());
  const headers=reply.header||reply.headers||{};
  for(const key of Object.keys(headers)){
    if(/^x-(cloudbase|tcb)-error-code$/i.test(key))values.push(headers[key]);
    if(/^x-cloudbase-upstream-status-code$/i.test(key)&&Number(headers[key])===403)info.upstream=true;
  }
  const message=typeof reply.errMsg==="string"?reply.errMsg:"";
  const conflict=[message,...values,body&&body.message,body&&body.errMsg].some(v=>
    typeof v==="string"&&/login|unauthenticated|未登录|timeout|超时|invalid_token/i.test(v));
  const forbidden=status===403||Number(reply.errCode)===403;
  if(conflict||info.upstream||status===401)return forbidden?"forbidden":"unknown";
  const known=["FUNCTIONS_PERMISSION_DENIED","PERMISSION_DENIED","ACCESS_DENIED","SECURITY_BLOCKED"];
  const matches=known.filter(code=>values.includes(code)||new RegExp("\\b"+code+"\\b").test(message));
  if(matches.length===1){
    info.symbol=matches[0];
    if(info.symbol!=="FUNCTIONS_PERMISSION_DENIED")return "limited";
    if(!status||status===403)return "denied";
  }
  if(forbidden)return "forbidden";
  return "unknown";
}

function phone(config,judge){
  const results={
    direct:["客户端可以直连","已收到独立测试函数的响应。暂停接入支付。"],
    denied:["云函数权限已拒绝调用","本次微信调用被拒绝。请截图发回核对。"],
    forbidden:["请求被拒绝","返回了 403，但还不能确定是哪一层拦截。请截图发回，无需反复重试。"],
    limited:["收到一般访问拒绝","未确认是云函数权限拦截。请截图发回核对。"],
    unknown:["暂时无法判断","没有收到可确认的结果。请将检查信息截图发回。"],
    expired:["验收已过期","本次窗口已结束，请勿重复扫码。"],
    unsupported:["微信版本不支持","请更新微信后再试。"]
  };
  return {
    data:{heading:"检查微信调用权限",tip:"只请求独立测试函数，不会下单或扣款。",busy:false,until:config.until},
    check(){
      if(this.data.busy)return;
      this.setData({busy:true,kind:"",heading:"正在检查…",tip:"",code:"",checkedAt:""});
      const checkedAt=new Date(Date.now()+28800000).toISOString().slice(11,19);
      let done=false,timer;
      const finish=(kind,r={},info={})=>{
        if(done)return;
        done=true;
        clearTimeout(timer);
        const lines=[];
        if(/^[1-5]\d\d$/.test(String(r.statusCode)))lines.push("HTTP "+Number(r.statusCode));
        if(/^-?\d{1,9}$/.test(String(r.errCode)))lines.push("微信错误码 "+Number(r.errCode));
        if(info.symbol)lines.push(info.symbol);
        if(info.upstream)lines.push("上游状态 403");
        if(info.format&&!info.symbol)lines.push("响应体："+info.format);
        this.setData({kind,heading:results[kind][0],tip:results[kind][1],busy:false,code:lines.join(" · "),checkedAt});
      };
      if(Date.now()>=config.start+7200000||Date.now()<config.start)return finish("expired");
      if(!wx.cloud||typeof wx.cloud.callHTTPFunction!=="function")return finish("unsupported");
      const receive=(r={})=>{
        const info={};
        finish(judge(r||{},config.start,info),r||{},info);
      };
      timer=setTimeout(()=>finish("unknown"),18000);
      try{
        wx.cloud.callHTTPFunction({name:config.name,config:{env:config.env},method:"POST",path:"/",
          data:{},timeout:15000,success:receive,fail:receive});
      }catch{finish("unknown");}
    }
  };
}

function compare(config,judge){
  const active=()=>Date.now()>=config.start&&Date.now()<config.start+7200000;
  const labels={direct:"收到本批响应",denied:"函数权限拒绝",forbidden:"请求被拒绝",limited:"一般拒绝",
    expired:"已到期",unknown:"未确认",timeout:"超时",unsupported:"微信不支持"};
  const request=name=>new Promise(resolve=>{
    if(!active())return resolve({kind:"expired"});
    if(!wx.cloud||typeof wx.cloud.callHTTPFunction!=="function")return resolve({kind:"unsupported"});
    let done=false;
    const timer=setTimeout(()=>finish("timeout"),18000);
    function finish(kind,reply={}){
      if(done)return;
      done=true;
      clearTimeout(timer);
      const codes=[];
      if(/^[1-5]\d\d$/.test(String(reply.statusCode)))codes.push("HTTP "+Number(reply.statusCode));
      if(/^-?\d{1,9}$/.test(String(reply.errCode)))codes.push("微信 "+Number(reply.errCode));
      resolve({kind,code:codes.join(" / ")});
    }
    function receive(reply,success){
      const r=reply||{},kind=judge(r,config.start);
      // A marker on the restricted side is always a warning, even on a failed callback.
      if(name===config.control&&kind==="direct"&&(!success||(r.statusCode!=null&&Number(r.statusCode)!==200)||Number(r.errCode||0)!==0))
        return finish("unknown",r);
      finish(kind,r);
    }
    try{
      wx.cloud.callHTTPFunction({name,config:{env:config.env},method:"POST",path:"/",data:{},timeout:15000,
        success:r=>receive(r,true),fail:r=>receive(r,false)});
    }catch{finish("unknown");}
  });
  const describe=r=>labels[r.kind]+(r.code?" · "+r.code:"");
  return {
    data:{heading:"对照两种调用权限",tip:"点一次检查两个测试入口，不会下单或扣款。",busy:false,until:config.until},
    async check(){
      if(this.data.busy)return;
      this.setData({busy:true,kind:"",heading:"正在对照…",tip:"",checkedAt:""});
      const checkedAt=new Date(Date.now()+28800000).toISOString().slice(11,19);
      const [open,locked]=await Promise.all([request(config.control),request(config.name)]);
      let kind="unknown",heading="未能确认权限差异",tip="请截图发回两项结果，无需反复检查。";
      if(locked.kind==="direct"){
        kind="direct";heading="受限入口可以调用";tip="请截图发回，暂不接入支付。";
      }else if(!active()||[open.kind,locked.kind].includes("expired")){
        kind="expired";heading="验收已到期";tip="本轮已结束，无需重试。";
      }else if(open.kind==="direct"&&locked.kind==="denied"){
        kind="denied";heading="对照符合预期";tip="对照入口正常，受限入口明确返回函数权限拒绝。请截图发回。";
      }else if(open.kind==="direct"&&["limited","forbidden"].includes(locked.kind)){
        kind="contrast";heading="一边成功，一边被拒绝";tip="已看到差异，具体拦截原因仍需核对。请截图发回。";
      }
      this.setData({busy:false,kind,heading,tip,checkedAt,open:describe(open),locked:describe(locked)});
    }
  };
}

module.exports={respond,verdict,phone,compare};
