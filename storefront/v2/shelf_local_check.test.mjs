import test from "node:test";
import assert from "node:assert/strict";
import { validate,receive } from "./shelf_local_check.mjs";
import { sha } from "./cloud_catalog.mjs";

test("本机一次性核验：忽略其他批次，拒绝无效核验与错误版本",async () => {
  const member=sha("synthetic");
  const value=await receive({},async ({run,port})=>{
    const send=body=>fetch("http://127.0.0.1:"+port+"/check",{method:"POST",body:JSON.stringify(body)});
    assert.equal((await send({run:"mismatch",member})).status,403);
    assert.equal((await (await send({run,hello:true})).json()).run,run);
    assert.equal((await send({run,member})).status,200);
  });
  assert.notEqual(value.run,"mismatch");
  validate(value);
  assert.throws(()=>validate({member:""}));
  assert.throws(()=>validate({error:"denied",member}));
  assert.throws(()=>validate({revision:"old",found:[1,6,2,2980]},member));
  validate({revision:member,found:[1,6,2,2980]},member);
});
