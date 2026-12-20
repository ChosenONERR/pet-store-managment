import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {startDesk} from "./checkout_desk.mjs";
import {defaults,validate,visible} from "./checkout_banners.mjs";

test("按北京时间含开始不含结束，配置异常回退原轮播",()=>{
  const rows=defaults().reverse();
  Object.assign(rows[0],{start:"2027-01-02T00:00",end:"2027-01-02T00:01"});
  const at=Date.parse("2027-01-01T16:00Z");
  assert.equal(validate(rows),"");
  assert.equal(visible(rows,at-1).length,3);
  assert.deepEqual(visible(rows,at),rows);
  assert.equal(visible(rows,at+60000).length,3);
  for(const override of [{start:"2027-02-31T00:00"},{end:rows[0].start},{image:"https://example.org"},
    {target:"__proto__"},{target:"other"},{key:"food"}]){
    const bad=structuredClone(rows);
    Object.assign(bad[0],override);
    assert.deepEqual(visible(bad,at),defaults());
  }
  rows.at(-1).target="care";
  assert(validate(rows));
});

test("轮播编辑需要有效登录，错误配置及过期版本均不覆盖已保存内容",async t=>{
  let now=0;
  const {server,confirm}=startDesk(()=>now);
  t.after(()=>server.close());
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  let cookie="";
  const post=(path,data)=>fetch(origin+"/"+path,{method:"POST",headers:{origin,cookie,"X-Desk":"1"},body:JSON.stringify(data)});
  assert.equal((await post("banners")).status,403);
  assert.equal((await post("banners/save",{})).status,403);
  const login=await post("login");
  cookie=login.headers.get("set-cookie").split(";")[0];
  assert(confirm((await login.json()).code));
  const draft=await (await post("banners")).json();
  draft.items.reverse();
  assert.equal((await post("banners/save",draft)).status,200);
  assert.equal((await post("banners/save",draft)).status,409);
  draft.version++;
  const invalid=structuredClone(draft);
  invalid.items.at(-1).end="2027-01-02T00:01";
  assert.equal((await post("banners/save",invalid)).status,400);
  assert.deepEqual(await (await post("banners")).json(),draft);
  now+=900001;
  assert.equal((await post("banners/save",draft)).status,403);
});
