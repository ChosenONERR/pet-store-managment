// One authorized original refund. Never rerun submit; check only after an interruption.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {settings} from "./shelf_private.mjs";
import {path} from "./checkout_p5_notice.mjs";
const exec=promisify(execFile),mode=process.argv[2];
const dir=resolve("outputs/checkout_p5_refund01"),table="checkout_p5_wechat_notice01";
const pay="petstar-pay-2zyv7xbn-demo-scfweb",tick="checkoutP5WechatRecovery",notice="checkoutP5WechatNotice";
const order="checkoutP5WechatOrder";
const pin="f3136887967c8a28d896fc2167f645dd67a725ef8ea2e66b8bf28334a30dfcff";
const sha=s=>createHash("sha256").update(s).digest("hex");
const ref=sha("original:"+pin).slice(0,32);
const original=async k=>JSON.parse(await readFile(resolve("outputs/checkout_p5_prepay02",k),"utf8"));
const save=(k,v)=>writeFile(join(dir,k),v,{flag:"wx",mode:0o600});
const json=async k=>JSON.parse(await readFile(join(dir,k),"utf8"));
const digest=v=>createHash("sha256").update(JSON.stringify(Object.entries(v).sort())).digest("hex");
let stage="inventory";
async function run(){
  const {env,appid,member:owner}=await settings();
  assert(/^[a-f0-9]{64}$/.test(owner));
  const bin=dirname((await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],
    {windowsHide:true})).stdout.split(/\r?\n/)[0]);
  assert(bin.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase()+"\\"));
  const location=join(bin,"../@cloudbase/cli");
  assert.equal(JSON.parse(await readFile(join(location,"package.json"))).version,"3.10.1");
  const exe=join(location,"bin/tcb");
  async function cli(...args){
    let largeBody;
    if(args[2]==="UpdateFunctionCode"||args[3]==="-d"||args[5]==="-d"){largeBody=args.at(-1);args[args.length-1]="-";}
    const opts={windowsHide:true,maxBuffer:8*1024*1024,timeout:155000};
    // ZIP bodies exceed the Windows command-line limit. Keep the package in
    // memory and supply the CLI's JSON argument through the child input pipe.
    const runner='const path=process.argv[1];process.argv[process.argv.indexOf("-")]=require("node:fs").readFileSync(0,"utf8");require(path)';
    const task=exec(process.execPath,[...(largeBody?["-e",runner]:[]),exe,...args,"--env-id",env,"--json"],opts);
    if(largeBody)task.child.stdin.end(largeBody);
    const r=JSON.parse((await task).stdout),d=r.data?.Response??r.data??r.Response??r;
    assert(!r.error&&r.success!==false&&!d.Error);
    return d;
  }
  const api=(op,extra)=>cli("api","tcb",op,"--body",JSON.stringify({EnvId:env,...extra}));
  const scf=(op,fn,extra={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:fn,...extra}));
  const addr=fn=>scf("GetFunctionAddress",fn);
  const rules=async()=>{const a=await api("DescribeSecurityRule",{ResourceType:"FUNCTION"});
    assert.equal(a.AclTag,"CUSTOM");return JSON.parse(a.Rule);};
  const db=async(command)=>(await cli("db","nosql","execute","--command",JSON.stringify([
    {TableName:table,CommandType:"QUERY",Command:JSON.stringify(command)}]))).results[0];
  const access=async()=>(await api("DescribeDatabaseACL",{CollectionName:table})).AclTag;
  assert(["inspect","retry","check","audit"].includes(mode));
  const {created,orderId}=await original("scope.json"),before=await original("verified.json");
  const until=created+16*60000;
  const num=v=>Number(v?.$numberDouble??v?.$numberInt??v?.$numberLong??v);
  const read=async()=>{
    const rows=await db({find:table,filter:{_id:orderId},limit:2});
    const [r]=rows;
    assert(rows.length===1&&r._id===orderId&&r.batch===orderId&&r.out_trade_no===orderId&&
      r.appid===appid&&r.openid===owner&&r.status==="paid"&&r.attempted===true&&r.released===true&&
      r.currency==="CNY"&&num(r.due)===1&&num(r.until)===until&&num(r.queryUntil)===until+3600000&&
      Math.abs(num(r.confirmedAt)-Date.parse("2026-12-21T23:32:42+08:00"))<60000&&
      /^[a-f0-9]{32}$/.test(orderId)&&/^\d{28}$/.test(r.transaction_id)&&sha(orderId+":"+r.transaction_id)===pin);
    return r;
  };

  const [f,routes,domains,acl,pa,ta,na,oa,tag,row]=await Promise.all([cli("fn","detail",pay),cli("gateway","route","list"),
    cli("gateway","domain","list"),rules(),addr(pay),addr(tick),addr(notice),addr(order),access(),read()]);
  assert(tag==="ADMINONLY"&&digest(acl)==="7545cd3c06ed9ba18b188168dae85455c6125e83e5e9dc6ec3fd87909dd5a01e"&&oa.CodeSha256===before.order&&
    na.CodeSha256==="ac1459bd2a7dcde5f3e2962eaf8032de66981bf86eea32c5cf45f0017ff2eaf4");
  const domain=domains.find(d=>d.IsDefault&&d.Enable&&d.Status==="SUCCESS")?.Domain;
  assert(domain?.startsWith(env+"-")&&domain.endsWith(".app.tcloudbase.com"));
  const vars=Object.fromEntries(f.Environment.Variables.map(v=>[v.Key,v.Value]));
  assert(vars.appId===appid&&/^\d{10}$/.test(vars.merchantId)&&vars.notifyURLPayResourceName===pay&&
    vars.notifyURLRefundsResourceName===pay&&vars.notifyURLCallbackType==="system");
  assert(acl[pay]?.invoke===false&&acl[tick]?.invoke===false&&vars.merchantId===row.mchid);
  stage="scope";
  assert(acl[notice]?.invoke===false&&!acl[order]&&acl["*"]?.invoke==="auth != null && auth.loginType != 'ANONYMOUS'");
  const route=routes[0];
  assert(routes.length===1&&route.Path===path&&route.domain===domain&&route.Enable&&route.EnablePathTransmission&&
    route.UpstreamResourceType==="WEB_SCF"&&route.UpstreamResourceName===notice);
  const invoke=async data=>{
    const r=await cli("fn","invoke",tick,"-d",JSON.stringify(data));
    return typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
  };
  async function verify(){
    const r=await read(),v=r.refund;
    assert(r.mchid===row.mchid);
    if(!v){console.log("No reservation visible. Do not resubmit.");return true;}
    assert(v.out_refund_no===ref&&v.transaction_id===row.transaction_id&&num(v.amount)===1);
    console.log({reserved:true,grantConsumed:r.refundGrant==="used",receipt:!!v.refund_id,
      queryConsumed:r.refundQueryGrant==="used",review:!!r.review});
    assert(!r.review);
    if(v.status==="processing")return false;
    assert(v.status==="refunded"&&typeof v.refund_id==="string"&&v.refund_id.length>0&&r.next===null&&
      r.refundGrant==="used"&&r.refundQueryGrant==="used");
    console.log("Verified ORIGINAL SUCCESS CNY 0.01; refund ID suffix",v.refund_id.slice(-6));
    return true;
  }
  async function check(){
    stage="check only";
    if(await verify())return;
    assert(Date.now()<(await json("verified.json")).queryUntil);
    await invoke({lookup:true});
    if(!await verify())console.log("Unconfirmed; query only");
  }
  const v=await json("verified.json");
  const {from,queryUntil}=await json("scope.json");
  const {at}=await json("attempted.json");
  assert(v.tick===ta.CodeSha256&&at>=from&&at<from+900000&&v.queryUntil===queryUntil&&Date.now()<queryUntil);
  if(await verify())return;
  assert(row.refundGrant==="used"&&row.refundQueryGrant==="used");
  if(mode==="check"||mode==="audit"){
    const locked=await json((await readdir(dir)).includes("retry_version.json")?"retry_version.json":"locked.json");
    assert(locked.pay===pa.CodeSha256);
    return mode==="audit"?audit():check();
  }
  const prior=await json("locked.json");
  assert(prior.pay===pa.CodeSha256&&!row.refund.refund_id);
  const {privateKey,publicKey}=generateKeyPairSync("ed25519");
  const retry={rev:num(row.rev),until:Math.min(Date.now()+600000,queryUntil),
    key:publicKey.export({type:"spki",format:"pem"})};
  assert(Number.isSafeInteger(retry.rev)&&retry.until>Date.now()+60000);
  const bill={matched:true,appid,mchid:row.mchid,orderId,amount:1,currency:"CNY",status:"SUCCESS",transaction_id:row.transaction_id};
  const refundOnly={bill,ref,from,until:from+900000,queryUntil};
  const url="https://"+domain+path;
  const policy={env,appid,owner,orderId,mchid:row.mchid,batch:orderId,until,
    payFunction:pay,prepay:false,routesVerified:true,paymentNotifyUrl:url,refundNotifyUrl:url,refundOnly};
  const fixed=JSON.stringify({policy,collectionName:table});
  const files={};
  const old=join(dir,"pay");
  for(const k of await readdir(old)){
    assert(/^(checkout_p5_[a-z_]+\.mjs|shelf_caller\.cjs|package\.json|index\.js|scf_bootstrap)$/.test(k));
    files[k]=await readFile(join(old,k),"utf8");
  }
  assert(files["index.js"].includes(fixed));
  files["index.js"]="const options="+JSON.stringify({...JSON.parse(fixed),retry})+";\n"+lookupOnly.toString()+
    '\nPromise.all([import("./checkout_p5_restricted.mjs"),import("./checkout_p5_cloudbase_pay.mjs"),import("./checkout_p5_wechat.mjs")]).then(([web,orders,protocol])=>web.listen(process.env,require("wechatpay-node-v3"),scope=>lookupOnly(options,scope,orders,protocol))).catch(()=>process.exit(1));\n';
  new Function("require",files["index.js"]);
  if(mode==="inspect")return console.log("Query-only code ready");
  const root=join(dir,"pay_retry");
  await mkdir(root);
  for(const [key,data] of Object.entries(files))await save("pay_retry/"+key,data);
    const {stdout:zip}=await exec(join(process.env.SystemRoot,"System32","tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",root,...Object.keys(files)],{encoding:"buffer",windowsHide:true});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0&&zip.readUInt16LE(end+10)===Object.keys(files).length);
    {
      const pos=zip.lastIndexOf("scf_bootstrap")-46;
      assert.equal(zip.readUInt32LE(pos),0x02014b50);
      zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
    }
  stage="lock payment host";
  assert((await addr(pay)).CodeSha256===prior.pay);
  await scf("UpdateFunctionCode",pay,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
  for(let n=0;n<12;n++){
    await new Promise(resolve=>setTimeout(resolve,5000));
    const result=await Promise.all([cli("fn","detail",pay),addr(pay)]).catch(()=>null);
    if(result&&result[0].Status==="Active"&&result[1].CodeSha256!==prior.pay){
      const version=result[1].CodeSha256;
      await save("retry_version.json",JSON.stringify({pay:version}));
      const preview=await audit();
      assert(preview?.payment==="SUCCESS"&&preview.refund?.http===404&&preview.refund.code==="RESOURCE_NOT_EXISTS");
      assert.deepEqual(await read(),row);
      assert((await addr(pay)).CodeSha256===version&&Date.now()<retry.until);
      await save("retry_attempt.json",JSON.stringify({at:Date.now()}));
      stage="single retry";
      const approval=sign(null,Buffer.from(JSON.stringify([ref,retry])),privateKey).toString("base64");
      try{
        const res=await cli("fn","invoke",pay,"-X","POST","-d",JSON.stringify({_action:"wxpay_refund",approval}));
        const result=typeof res.body==="string"?JSON.parse(res.body):res.body;
        console.log("retry",res.status,/^[A-Z_]{2,40}$/.test(result?.code)?result.code:"UNKNOWN");
      }catch{console.log("unknown; query only");}
      return audit();
    }
  }
  throw Error();
  async function audit(){
    stage="query direct";
    const response=await cli("fn","invoke",pay,"-X","POST","-d",JSON.stringify({_action:"wxpay_refund_query",audit:true}));
    const body=typeof response.body==="string"?JSON.parse(response.body):response.body;
    assert(response.status===200&&body.payment&&body.refund);
    for(const k of ["payment","refund"]){
      const item=body[k],code=item?.code??item;
      assert(/^[A-Z_]{2,40}$/.test(code));
      console.log(k,code,Number(item?.http)||"");
    }
    if(body.refund==="SUCCESS")return check();
    return body;
  }
}
// Signed single retry and read-only diagnostic for the already consumed approval.
// The existing private merchant SDK never leaves this process.
function lookupOnly(options,scope,orders,protocol){
  const target=orders.wechatNoticeTarget({...options,allowRefund:()=>false},scope);
  const {policy:p}=options,plan=p.refundOnly;
  return {...target,bindRefund(sdk){
    const normal=target.bindRefund(sdk);
    return async data=>{
      const submit=data._action==="wxpay_refund"&&typeof data.approval==="string";
      if(!submit&&data.audit!==true)return normal(data);
      const denied={status:403,body:{code:"DENIED"}};
      const {retry}=options;
      if(submit){
        if(Date.now()>=retry.until||!require("node:crypto").verify(null,Buffer.from(JSON.stringify([plan.ref,retry])),
          retry.key,Buffer.from(data.approval,"base64")))return denied;
      }else if(data._action!=="wxpay_refund_query"||Date.now()>=plan.queryUntil||
        Object.keys(data).some(k=>!["_action","audit","envName"].includes(k)))return denied;
      const reader=Object.create(sdk),base="https://api.mch.weixin.qq.com/v3/";
      reader.createHttp({async get(url,headers){
        if(![base+"refund/domestic/refunds/"+plan.ref,
          base+"pay/transactions/out-trade-no/"+p.orderId+"?mchid="+p.mchid].includes(url))throw Error();
        const res=await fetch(url,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(3800)});
        try{
          const result=protocol.verifiedBody({raw:Buffer.from(await res.arrayBuffer()),
            headers:Object.fromEntries(res.headers)},scope.platformKey,Date.now());
          if(res.status===200)return result;
          return {failure:/^[A-Z_]{2,40}$/.test(result?.code)?result.code:"ERROR",http:res.status};
        }catch{return {failure:"UNVERIFIED",http:res.status};}
      }});
      const status=async (payment)=>{
        try{
          const r=payment?await reader.query({out_trade_no:p.orderId}):await reader.find_refunds(plan.ref);
          if(r.failure)return {code:r.failure,http:r.http};
          const a=r.amount;
          if(r.transaction_id!==plan.bill.transaction_id||r.out_trade_no!==p.orderId||
            a?.currency!=="CNY"||a.total!==1||a.payer_total!==1)return "MISMATCH";
          if(payment)return r.appid===p.appid&&r.mchid===p.mchid&&["SUCCESS","REFUND"].includes(r.trade_state)
            ?r.trade_state:"UNKNOWN";
          return r.out_refund_no===plan.ref&&r.refund_id&&r.channel==="ORIGINAL"&&a.refund===1&&a.payer_refund===1&&
            ["SUCCESS","PROCESSING","CLOSED","ABNORMAL"].includes(r.status)?r.status:"UNKNOWN";
        }catch{return "UNAVAILABLE";}
      };
      const [payment,refund]=await Promise.all([status(true),status(false)]);
      if(!submit)return {status:200,body:{payment,refund}};
      if(payment!=="SUCCESS"||refund?.http!==404||refund.code!=="RESOURCE_NOT_EXISTS")return denied;
      const tx=plan.bill.transaction_id;
      const claimed=await require("wx-server-sdk").database().collection(options.collectionName).where({
        _id:p.orderId,openid:p.owner,mchid:p.mchid,appid:p.appid,transaction_id:tx,status:"paid",due:1,
        rev:retry.rev,refundGrant:"used","refund.out_refund_no":plan.ref,"refund.status":"processing",
        "refund.amount":1,"refund.transaction_id":tx
      }).update({data:{rev:retry.rev+1}});
      if(claimed.stats.updated!==1||Date.now()>=retry.until)return denied;
      const writer=Object.create(sdk);
      let code="UNKNOWN";
      const {attachPaymentHttp}=await import("./checkout_p5_pay_common.mjs");
      attachPaymentHttp(writer,{policy:p,platformKey:scope.platformKey,
        allowRefund:(id,ref)=>id===tx&&ref===plan.ref&&Date.now()<retry.until,
        request:async(url,opts)=>{
          const res=await fetch(url,opts);
          if(res.status!==200){
            const err=protocol.verifiedBody({raw:Buffer.from(await res.clone().arrayBuffer()),
              headers:Object.fromEntries(res.headers)},scope.platformKey,Date.now());
            if(/^[A-Z_]{2,40}$/.test(err.code))code=err.code;
          }
          return res;
        }});
      try{
        await writer.refunds({transaction_id:tx,out_refund_no:plan.ref,notify_url:p.refundNotifyUrl,
          amount:{total:1,refund:1,currency:"CNY"}});
        code="RECEIVED";
      }catch{}
      return {status:200,body:{code}};
    };
  }};
}
run().catch(e=>{
  console.error(stage,["ENOENT","EEXIST","ERR_ASSERTION","ETIMEDOUT","ENAMETOOLONG"].includes(e.code)?e.code:"unconfirmed",
    e.stack?.match(/refund_live\.mjs:(\d+)/)?.[1]??"");
  process.exitCode=1;
});
