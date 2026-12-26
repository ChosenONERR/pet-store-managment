import test from "node:test";
import assert from "node:assert/strict";
import {catalogue} from "./shelf_customer.cjs";
import {reader} from "./shelf_reader.mjs";
import {snapshots} from "./checkout_p5_retail.mjs";
import {trialFiles} from "./shelf_trial.mjs";
import {sha,checkManifest} from "./cloud_catalog.mjs";

const appid="wx"+"a".repeat(16), env="xingban-pet-"+"b".repeat(17);
const context={environment:{WX_APPID:appid,WX_OPENID:"guest"}};
const folder="c".repeat(32), root="cloud://example/shelfPrivate";
const path=k=>"cloud://"+env+"/shelf/images/"+k+".webp";
const url=k=>"https://example.invalid/"+k+".webp";
const [a,b,c]=["a","b","c"].map(sha);

function fixture(reply=rows=>rows) {
  const calls=[];
  const cfg={appid,env,root,access:"customers",revision:sha("one"),
    images:{[a]:folder,[b]:folder,[c]:folder}};
  const cloud={
    getWXContext:()=>({APPID:appid,OPENID:"guest",ENV:env}),
    async getTempFileURL({fileList}) {
      assert(fileList.every(f=>f.maxAge===900));
      calls.push(fileList.map(f=>f.fileID));
      const rows=fileList.map(({fileID})=>({fileID,status:0,
        tempFileURL:"https://example.invalid/"+fileID.split("/").pop()}));
      return {fileList:reply(rows.reverse(),calls.length)};
    }
  };
  const create=(extra={})=>catalogue({...cfg,...extra},cloud,
    ({sign})=>event=>sign(event.keys.map(path)));
  const run=create();
  const get=(...keys)=>run({action:"list",keys},context);
  return {calls,cfg,cloud,create,run,get};
}

test("并发重叠、重复图片和乱序回包按原路径返回，只请求未命中项",async()=>{
  const {get,calls}=fixture();
  const expected=keys=>keys.map(k=>({fileID:path(k),tempFileURL:url(k)}));
  assert.deepEqual(await Promise.all([get(a,b,a),get(b,c),get(a,b)]),
    [expected([a,b,a]),expected([b,c]),expected([a,b])]);
  assert.deepEqual(await get(c,a),expected([c,a]));
  assert.deepEqual(calls,[[a,b],[c]].map(keys=>keys.map(k=>root+"/"+folder+"/"+k+".webp")));
});

test("从取链请求开始只复用 120 秒；到期并发合并，换版立即重新取链",async t=>{
  let now=0;
  t.mock.method(Date,"now",()=>now);
  const {get,create,calls}=fixture(rows=>{now+=1000;return rows;});
  await get(a);
  now=119999;
  await get(a);
  assert.equal(calls.length,1);
  now++;
  await Promise.all([get(a),get(a)]);
  assert.equal(calls.length,2);
  await create({revision:sha("two")})({action:"detail",keys:[a]},context);
  assert.equal(calls.length,3);
});

test("第 779 秒返回的链接仍能覆盖预览转购物车的完整缓存期和安全余量",async t=>{
  let now=0;
  t.mock.method(Date,"now",()=>now);
  const {get}=fixture(rows=>rows.map(row=>({...row,tempFileURL:row.tempFileURL+"?issued="+now})));
  const [first]=await get(a);
  now=779000;
  const [next]=await get(a);
  assert.notEqual(next.tempFileURL,first.tempFileURL);
  const issued=Number(new URL(next.tempFileURL).searchParams.get("issued"));
  assert.ok(issued+900000 >= now+60000+600000+120000);
});

test("混合命中等待新图时跨过复用期限，只补签超时的旧图",async t=>{
  let now=0;
  t.mock.method(Date,"now",()=>now);
  const {get,calls}=fixture((rows,n)=>{
    if(n===2) now+=2000;
    return rows.map(row=>({...row,tempFileURL:row.tempFileURL+"?batch="+n}));
  });
  await get(a);
  now=119000;
  const rows=await get(a,b,a);
  assert.deepEqual(rows.map(r=>r.tempFileURL),[url(a)+"?batch=3",url(b)+"?batch=2",url(a)+"?batch=3"]);
  assert.deepEqual(calls[2],calls[0]);
});

test("取链连续超时只重试一次，不返回老链接，下一次可恢复",async t=>{
  let now=0;
  t.mock.method(Date,"now",()=>now);
  const {get,calls}=fixture((rows,n)=>{
    if(n<=2) now+=120000;
    return rows;
  });
  await assert.rejects(get(a),/图片未就绪/);
  assert.equal(calls.length,2);
  await get(a);
  await get(a);
  assert.equal(calls.length,3);
});

test("取链失败、缺项、错误状态及无效链接不缓存，并发失败后可重试",async()=>{
  for(const fail of [()=>{throw Error("offline")},()=>[],rows=>[...rows,...rows],
    ([row])=>[{...row,status:1}], ...["http://example.invalid","https://","https://bad host",null]
      .map(tempFileURL=>([row])=>[{...row,tempFileURL}])]){
    const {get,calls}=fixture((rows,n)=>n===1?fail(rows):rows);
    await Promise.all([assert.rejects(get(a)),assert.rejects(get(a))]);
    await get(a);
    await get(a);
    assert.equal(calls.length,2);
  }
});

test("第 513 张图淘汰首条，近期图片仍命中",async()=>{
  const {create,calls}=fixture();
  const keys=Array.from({length:513},(_,i)=>sha(String(i)));
  const run=create({images:Object.fromEntries(keys.map(k=>[k,folder]))});
  const list=keys=>run({action:"list",keys},context);
  for(let i=0;i<keys.length;i+=100) await list(keys.slice(i,i+100));
  await list([keys[512],keys[0]]);
  assert.equal(calls.length,7);
  assert.deepEqual(calls.at(-1),[root+"/"+folder+"/"+keys[0]+".webp"]);
});

test("命中缓存仍需准入、操作和图片目录校验",async()=>{
  const {run,create,get,calls}=fixture();
  await get(a);
  const event={action:"list",keys:[a]};
  assert.deepEqual(await run(event,{}),{denied:true});
  assert.deepEqual(await run({...event,action:"write"},context),{denied:true});
  assert.deepEqual(await create({access:"members",members:[]})(event,context),{denied:true});
  await assert.rejects(create({images:{}})(event,context),/未核实/);
  assert.equal(calls.length,1);
});

test("首页恢复五件整页，与普通列表均保留规格和缩略图",async()=>{
  const {cloud,cfg}=fixture();
  const raw=(await trialFiles(appid,env,sha("sample"))).get("functions/shelfTrial/catalog.json");
  const images=Object.fromEntries([...checkManifest(JSON.parse(raw)).keys()].map(k=>[k,folder]));
  const run=catalogue({...cfg,revision:sha(raw),images},cloud,reader,async()=>Buffer.from(raw));
  for(const mode of ["hot",""]){
    const page=await run({action:"list",mode},context);
    assert.equal(page.items.length,5);
    assert.ok(page.items.every(p=>p.thumb && p.variants.every(v=>v.id && v.thumb && v.name)));
    if(page.nextOffset!==null)assert.equal(page.nextOffset,5);
  }
});

test("零售快照 30 秒重读后重新创建 catalogue，列表、详情与带图报价复用同版图片",async t=>{
  const {cloud,cfg,calls}=fixture();
  const raw=(await trialFiles(appid,env,sha("sample"))).get("functions/shelfTrial/catalog.json");
  const doc=JSON.parse(raw),updatedAt=Date.parse(doc.date);
  const images=Object.fromEntries([...checkManifest(doc).keys()].map(k=>[k,folder]));
  const batch={raw,updatedAt,revision:sha(raw),images,root,allowed:[]};
  let now=updatedAt;
  t.mock.method(Date,"now",()=>now);
  cloud.downloadFile=async()=>({fileContent:Buffer.from(JSON.stringify(batch))});
  const current=snapshots(cloud,{root,floor:0});
  const handler=s=>catalogue({...cfg,...s},cloud,reader,async()=>Buffer.from(s.raw));
  const first=await current();
  const {items:[{id,thumb}]}=await handler(first)({action:"list"},context);
  now+=30000;
  const next=await current();
  assert.notEqual(first,next);
  const run=handler(next);
  assert.equal((await run({action:"detail",id},context)).item.thumb,thumb);
  assert.equal((await run({action:"quote",ids:[id],photos:true},context)).items[0].thumb,thumb);
  assert.equal(calls.length,1);
});
