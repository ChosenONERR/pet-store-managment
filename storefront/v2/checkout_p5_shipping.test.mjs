import test from "node:test";
import assert from "node:assert/strict";
import {pickupReporter} from "./checkout_p5_pickup_report.mjs";
import probe from "./checkout_p5_shipping.cjs";
const policy={appid:"wx"+"a".repeat(16),mchid:"test",env:"local",reportPickup:true};
const url="/wxa/sec/order/upload_shipping_info";
const body={logistics_type:4,delivery_mode:1,order_key:{order_number_type:2,transaction_id:"test"},
  shipping_list:[{item_desc:"商品"}],payer:{openid:"user"},upload_time:new Date().toISOString()};
const response=data=>({ok:true,json:async()=>data});
test("云端查询不把权限错误视为未开通",async()=>{
  const cloud={openapi:()=>({wxa:{sec:{order:{isTradeManaged:async()=>{throw {errCode:48001};}}}}})};
  const result=await probe.status(cloud,policy.appid);
  assert.equal(result.code,48001);
  assert.equal(result.managed,undefined);
});
test("只读权限查询不发送交付，无授权时保留未知",async()=>{
  const paths=[];
  const client=pickupReporter(policy,"sample",async(u,options)=>{
    const {origin,pathname}=new URL(u);
    assert.equal(origin,"https://api.weixin.qq.com");
    paths.push(pathname);
    if(pathname==="/cgi-bin/stable_token"){
      assert.equal(JSON.parse(options.body).force_refresh,false);
      return response({access_token:"local",expires_in:7200});
    }
    assert.deepEqual(JSON.parse(options.body),{appid:policy.appid});
    return response(pathname.endsWith("managed")?{errcode:48001}:{errcode:0,completed:false});
  });
  assert.deepEqual(await client.check(),{is_trade_managed:{code:48001,value:null},completed:{code:0,value:false}});
  assert.equal(paths.length,3);
  assert(!paths.includes(url));
});
test("关闭时不能上报，开启后仅用户自提；结果不明确禁止自动重放",async()=>{
  let sent=0;
  const request=async(u,options)=>{
    if(u.endsWith("/stable_token"))return response({access_token:"local",expires_in:7200});
    assert.equal(new URL(u).pathname,url);
    assert.deepEqual(JSON.parse(options.body),body);
    if(++sent===1)throw Error(u);
    return response({errcode:0});
  };
  const options={signal:new AbortController().signal};
  const disabled=pickupReporter({...policy,reportPickup:false},"sample",request);
  assert.equal(pickupReporter(policy,undefined,request).enabled(),false);
  await assert.rejects(disabled.post(url,body,options));
  const client=pickupReporter(policy,"sample",request);
  await assert.rejects(client.post(url,{...body,logistics_type:1},options));
  await assert.rejects(client.post("/other",body,options));
  assert.equal(sent,0);
  await assert.rejects(client.post(url,body,options),{message:"微信接口未确认"});
  assert.equal(sent,1);
  assert.deepEqual(await client.post(url,body,options),{errcode:0});
});
