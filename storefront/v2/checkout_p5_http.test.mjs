import {test} from "node:test";
import assert from "node:assert/strict";
import trial from "./checkout_p5_http.cjs";

test("only POST responds during this exact two-hour window, regardless of transport prefix",t=>{
  const start=100000;
  t.mock.timers.enable({apis:["Date"],now:start});
  const call=(method="POST",url="/")=>{
    const reply={};
    trial.respond({method,url},{writeHead:n=>reply.statusCode=n,end:data=>reply.data=data},start);
    return reply;
  };
  assert.equal(call("GET").statusCode,404);
  assert.deepEqual(call("POST","/other"),call());
  t.mock.timers.tick(7199999);
  assert.equal(trial.verdict(call(),start),"direct");
  t.mock.timers.tick(1);
  assert.equal(call().statusCode,410);
  assert.equal(trial.verdict(call(),start),"expired");
});

test("never count generic errors, wrong batches or transport failure as specific denial",()=>{
  const start=Date.now();
  for(const r of [{errMsg:"timeout"},{data:{trial:"p5-access",start:start-1}},
    {errMsg:"未登录 FUNCTIONS_PERMISSION_DENIED"},{data:"not json"}])
    assert.equal(trial.verdict(r,start),"unknown");
  assert.equal(trial.verdict({errMsg:"PERMISSION_DENIED"},start),"limited");
  assert.equal(trial.verdict({data:{code:"FUNCTIONS_PERMISSION_DENIED"}},start),"denied");
  assert.equal(trial.verdict({data:{trial:"p5-access",start},statusCode:403},start),"direct");
});

test("403 alone is not a specific denial, including conflicting messages or upstream responses",()=>{
  const start=Date.now(),code="FUNCTIONS_PERMISSION_DENIED";
  for(const r of [{},{data:"not json"},{data:{message:code}},{data:{code},errMsg:"timeout"},
    {data:{code},header:{"X-Cloudbase-Upstream-Status-Code":"403"}},
    {data:{code},errCode:"PERMISSION_DENIED"},{data:{code:"NOT_"+code}}])
    assert.equal(trial.verdict({statusCode:403,...r},start),"forbidden");
  assert.equal(trial.verdict({errCode:403},start),"forbidden");
  assert.equal(trial.verdict({statusCode:401,data:{code}},start),"unknown");
  assert.equal(trial.verdict({statusCode:403,data:{code:"PERMISSION_DENIED"}},start),"limited");
});

test("recognizes dedicated error fields without passing the raw content to the UI",()=>{
  const start=Date.now(),code="FUNCTIONS_PERMISSION_DENIED";
  for(const r of [{data:code},{data:{errCode:code}},{data:{Error:{Code:code}}},
    {data:JSON.stringify({error_code:code})},{header:{"X-Cloudbase-Error-Code":code}}]){
    const info={};
    assert.equal(trial.verdict({statusCode:403,...r},start,info),"denied");
    assert.equal(info.symbol,code);
  }
});

test("phone sends once on tap, ignores duplicate callbacks, does not render raw errors",()=>{
  const requests=[];
  globalThis.wx={cloud:{callHTTPFunction:r=>requests.push(r)}};
  try{
    const p=trial.phone({name:"trial",start:Date.now()},trial.verdict);
    p.setData=data=>Object.assign(p.data,data);
    assert.equal(requests.length,0);
    p.check();
    p.check();
    assert.equal(requests.length,1);
    assert.equal(requests[0].path,"/");
    requests[0].fail({errMsg:"private FUNCTIONS_PERMISSION_DENIED"});
    requests[0].success({});
    assert.equal(p.data.kind,"denied");
    assert(!JSON.stringify(p.data).includes("private"));
    p.check();
    requests[1].success({statusCode:403,header:{Authorization:"private"},data:{code:"private",message:"private"}});
    assert.equal(p.data.kind,"forbidden");
    assert.match(p.data.code,/HTTP 403/);
    assert.match(p.data.checkedAt,/^\d\d:\d\d:\d\d$/);
    assert.doesNotMatch(JSON.stringify(p.data),/private|网络|FUNCTIONS_PERMISSION_DENIED/);
  }finally{delete globalThis.wx;}
});

test("one tap compares two fixed targets; a 403 alone only establishes a difference",async()=>{
  const requests=[],start=Date.now();
  const ok={data:{trial:"p5-access",start},statusCode:200};
  const blocked={errCode:403,errMsg:"private"};
  const specific={data:{code:"FUNCTIONS_PERMISSION_DENIED"},statusCode:403};
  globalThis.wx={cloud:{callHTTPFunction:r=>requests.push(r)}};
  try{
    const p=trial.compare({name:"restricted",control:"control",start},trial.verdict);
    p.setData=data=>Object.assign(p.data,data);
    for(const [open,locked,kind] of [[ok,blocked,"contrast"],[ok,specific,"denied"],
      [{data:JSON.stringify(ok.data)},blocked,"contrast"],[blocked,blocked,"unknown"],[ok,ok,"direct"],[blocked,ok,"direct"],
      [{...ok,statusCode:403},specific,"unknown"],[{...ok,data:{trial:"p5-access",start:start-1}},specific,"unknown"]]){
      const check=p.check();
      await p.check();
      assert.deepEqual(requests.map(r=>r.name),["control","restricted"]);
      const [a,b]=requests.splice(0);
      b.fail(locked);
      b.success(ok);
      a.success(open);
      await check;
      assert.equal(p.data.kind,kind);
      assert(!JSON.stringify(p.data).includes("private"));
      if(kind==="contrast")assert.match(p.data.locked,/微信 403/);
    }
  }finally{delete globalThis.wx;}
});

test("missing response times out, late response cannot overwrite; expired comparison calls neither",async t=>{
  const requests=[],start=100000;
  t.mock.timers.enable({apis:["Date","setTimeout"],now:start});
  globalThis.wx={cloud:{callHTTPFunction:r=>requests.push(r)}};
  try{
    const p=trial.compare({name:"restricted",control:"control",start},trial.verdict);
    p.setData=data=>Object.assign(p.data,data);
    const check=p.check();
    requests[0].success({data:{trial:"p5-access",start},statusCode:200});
    t.mock.timers.tick(18000);
    await check;
    requests[1].fail({errCode:403});
    assert.equal(p.data.kind,"unknown");
    assert.equal(p.data.locked,"超时");
    t.mock.timers.tick(7200000);
    await p.check();
    assert.equal(p.data.kind,"expired");
    assert.equal(requests.length,2);
  }finally{delete globalThis.wx;}
});
