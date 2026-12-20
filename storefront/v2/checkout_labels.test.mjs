import test from "node:test";
import assert from "node:assert/strict";
import {productKey} from "./data.mjs";
import {sha} from "./cloud_catalog.mjs";
import {issuePilot,openPilot} from "./checkout_labels.mjs";

const row=n=>({
  id:productKey(String(100000+n)),code:String(n),shelf:Math.floor(n/1000),
  name:"用品",spec:String(n),brand:"",category:"用品",paths:["用品"],quantity:3,
  originalPrice:10,discountPrice:null,rank:1,single:true,group:null,
  thumb:"a".repeat(64),gallery:["b".repeat(64)]
});
const rows=[5001,5002,5003,5004,5005,5006,6001,6002,6003,6004,6005,6006].map(row);
function batch(n,items){
  const raw=JSON.stringify({version:1,date:"2026-12-1"+n,tree:[["用品",[]]],rows:items});
  return {raw,info:{at:n,revision:sha(raw)}};
}
const history=[batch(1,rows)];
const record=issuePilot(history);
const original=openPilot(record,history);
const confirmed=new Map(original.changes().map(r=>[r.scene,r.current]));
const scene=record.data.labels.find(l=>l.id===row(5001).id).scene;
const changed=extra=>batch(2,[{...rows[0],...extra},...rows.slice(1)]);

test("电商标题写一根时按整袋规格显示；计价单位变化须重打",()=>{
  const items=[{...rows[0],name:"火腿肠一根",spec:"一袋混合口味 30 根",originalPrice:22.99},...rows.slice(1)];
  const history=[batch(1,items)];
  const pilot=openPilot(issuePilot(history),history);
  const {current,scene}=pilot.changes().find(r=>r.current.kw==="5001");
  assert.equal(current.unit,"袋");
  assert.equal(current.cents,2299);
  const changes=pilot.changes(new Map([[scene,{...current,unit:"件"}]]));
  assert.deepEqual(changes.find(r=>r.scene===scene).flags,["price"]);
});

test("重号、缺货、曾换规格的行不入样；映射按批次校验",()=>{
  const extra=[row(5053),{...row(5054),code:"5053"},{...row(5055),quantity:0},row(5056)];
  const batches=[batch(1,rows.concat(extra)),batch(2,rows.concat(extra.slice(0,3),{...row(5056),spec:"S"}))];
  const sample=issuePilot(batches);
  assert.equal(new Set(sample.data.labels.map(r=>r.scene)).size,12);
  assert(sample.data.labels.every(l=>rows.some(r=>r.id===l.id)));
  assert.throws(()=>openPilot(sample,batches.slice(1)));
  sample.data.labels[0].id=extra[0].id;
  assert.throws(()=>openPilot(sample,batches));
  assert.equal(original.resolve("5053").state,"invalid");
  assert.equal(original.resolve([scene]).state,"invalid");
});

test("移架改号、旧号被另一规格使用仍指向原品，按贴好版本列差异",()=>{
  const next=batch(2,[{...rows[0],shelf:6,code:"6045",discountPrice:8},...rows.slice(1),
    {...row(5099),code:"5001"}]);
  const pilot=openPilot(JSON.parse(JSON.stringify(record)),history.concat(next));
  assert.equal(pilot.resolve(scene).product.id,rows[0].id);
  assert.equal(pilot.resolve(scene).product.discountPrice,8);
  assert.deepEqual(pilot.changes(confirmed).filter(r=>r.flags.length).map(r=>r.flags),[["moved","price"]]);
  assert(pilot.changes().every(r=>r.flags.includes("new")));
  assert(original.changes(confirmed).every(r=>!r.flags.length));
});

test("换尺码后改回、下架再上架、同号重建不恢复旧码",()=>{
  const gone=batch(2,[...rows.slice(1),{...row(5099),code:"5001"}]);
  assert.equal(openPilot(record,history.concat(gone)).resolve(scene).state,"removed");
  for(const change of [gone,changed({spec:"S"}),changed({brand:"新品牌"}),changed({single:false,minimum:3})]){
    const pilot=openPilot(record,history.concat(change,batch(3,rows)));
    assert.deepEqual(pilot.resolve(scene),{state:"review"});
  }
  const empty=openPilot(record,history.concat(changed({quantity:0})));
  assert.equal(empty.resolve(scene).product.inStock,false);
  assert.deepEqual(empty.changes(confirmed).find(r=>r.scene===scene).flags,["stock"]);
});
