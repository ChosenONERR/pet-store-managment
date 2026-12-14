import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { receiver } from "./wish_receiver.mjs";
import source from "../storefront/miniprogram/source.js";

test("小程序至心愿接收端：拒绝越界、部分失败、重试与重复提交", async () => {
  const rows = new Map();
  let sends = 0;
  const server = receiver(async (op, entry) => {
    if (entry.text === "模拟写表失败") throw Error();
    if (!rows.has(entry.id)) rows.set(entry.id, { status:"待发送", text:entry.text });
    const row = rows.get(entry.id);
    if (row.text !== entry.text) throw Error();
    if (op === "-Sent") row.status = "已发送";
    return row;
  }, async entry => {
    assert.equal(entry.text, "店铺会搞活动吗？");
    if (++sends === 1) throw Error("模拟断连");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port + "/api/wishes";
  const item = {id:"wish-"+"a".repeat(32),text:"店铺会搞活动吗？"};
  globalThis.wx = { getDeviceInfo: () => ({platform:"devtools"}),
    request({url:target, header, data, method, success, fail}) {
      assert.equal(target, "http://127.0.0.1:11697/api/wishes");
      fetch(url,{ method, headers:header, body:JSON.stringify(data) })
        .then(async r => success({statusCode:r.status,data:await r.json()})).catch(fail);
    } };
  try {
    assert.equal(source.selectSource({local:"1"}).submitWish,undefined);
    const { submitWish } = source.selectSource({local:"1",wishes:"1"});
    assert.equal((await fetch(url)).status,403);
    for (const data of [{...item, recipient:"other"}, {...item,text:"  "}, {...item,text:"模拟写表失败"},
      {...item,text:"微信号：sample_id"}]) await assert.rejects(submitWish(data));
    assert.equal(rows.size,0);
    assert.equal(sends,0);
    assert.deepEqual(await submitWish(item),{id:item.id,saved:true,notified:false});
    assert.equal((await submitWish(item)).notified,true);
    assert.equal((await submitWish(item)).notified,true);
    assert.equal(rows.size,1);
    assert.equal(sends,2);
    await assert.rejects(submitWish({...item,text:"冲突"}));
    wx.getDeviceInfo = () => ({platform:"android"});
    assert.equal(source.selectSource({local:"1",wishes:"1"}).submitWish,undefined);
  } finally { server.close(); delete globalThis.wx; }
});
