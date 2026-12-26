import test from "node:test";
import assert from "node:assert/strict";
import {samples,generate} from "./checkout_trial_codes.mjs";

const ids=[1,2,3,4,5,6],appid="wx"+"1".repeat(16);
const labels=ids.map(id=>({id,scene:"t2_"+"a".repeat(19)+id}));
const rows=ids.map(id=>({id,quantity:id===6?0:2,code:"kw"+id+"101",gallery:["photo"],originalPrice:2}));

test("仅选择通过绑定与库存检查的五个不同货架，生成参数仅限体验版",async()=>{
  const batch={labels,data:{raw:JSON.stringify({rows}),allowed:ids}};
  const items=samples(batch);
  assert.throws(()=>samples({...batch,data:{...batch.data,allowed:ids.slice(1)}}));
  let calls=0;
  const files=await generate(appid,"x".repeat(32),items,async(url,o)=>{
    const body=JSON.parse(o.body);
    if(!calls++)return Response.json({access_token:"dummy"});
    assert.equal(new URL(url).pathname,"/wxa/getwxacodeunlimit");
    assert.deepEqual(body,{page:"pages/cart",scene:labels[calls-2].scene,env_version:"trial",check_path:true,width:640});
    return new Response(Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(1024,calls)]));
  });
  assert.equal(files.length,5);
  assert.equal(calls,6);
  await assert.rejects(generate(appid,"x".repeat(32),items,async()=>Response.json({errcode:40013})),{code:40013});
});
