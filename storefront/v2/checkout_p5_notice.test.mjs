import test from "node:test";
import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {path,relay} from "./checkout_p5_notice.mjs";
const headers={"content-type":"application/json; charset=UTF-8",authorization:"discard",
  "wechatpay-signature":"example","wechatpay-nonce":"example","wechatpay-serial":"example","wechatpay-timestamp":"1"};
const data={event_type:"TRANSACTION.SUCCESS",resource_type:"encrypt-resource",
  resource:{algorithm:"AEAD_AES_256_GCM",ciphertext:"a"}};
const request=(body=data,patch={})=>Object.assign(Readable.from([Buffer.from(JSON.stringify(body,null,2))]),
  {url:path,method:"POST",headers,...patch});
test("单一路径只转发签名头和原始字节，不转发客户端指令",async()=>{
  let calls=0;
  const send=async packet=>{
    calls++;
    assert.equal(packet._action,"p5_notice");
    assert.equal(Buffer.from(packet.body,"base64").toString(),JSON.stringify(data,null,2));
    assert.equal(packet.headers.authorization,undefined);
    return {requestId:"unit",result:{code:"SUCCESS"}};
  };
  for(const req of [request({...data,_action:"wxpay_order"}),request({ParsedContent:{}}),request(data,{headers:{}}),
    request(data,{url:path+"/order"}),request(data,{method:"GET"})])assert.equal((await relay(req,send)).status,400);
  assert.equal((await relay(request(),send)).status,204);
  assert.equal(calls,1);
});
test("上游超时、拒绝或无回执时不应答成功",async()=>{
  for(const reply of [null,{requestId:"x",result:{code:"FAIL"}},{requestId:"x",statusCode:500,result:{code:"SUCCESS"}}])
    assert.equal((await relay(request(),async()=>reply)).status,500);
});
