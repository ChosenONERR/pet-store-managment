import test from "node:test";
import assert from "node:assert/strict";
import {printRows} from "./checkout_print.mjs";

const captions=["M","L"].map(spec=>({name:"猫窝",spec,title:"猫窝",variant:spec+" 码"}));
const row=(kw,spec)=>({
  scene:"sample-"+spec,current:{shelf:Number(kw[0]),kw,name:"猫窝",spec,unit:"件",cents:2000},flags:["new"]
});
const pilot=(...rows)=>({changes:()=>rows,resolve:()=>({state:"ok"})});
const m=row("6003","M"),l=row("6002","L");
test("按货架和 KW 排序，换号补打仍保留原码和尺码",()=>{
  const moved=row("5003","M");
  const p=pilot(l,moved);
  assert.deepEqual(printRows(p,captions).map(r=>r.kw),["5003","6002"]);
  const [item]=printRows(p,captions,["5003"]);
  assert.equal(item.scene,m.scene);
  assert.equal(item.variant,"M 码");
  assert.throws(()=>printRows(p,captions,["6003"]));
  assert.throws(()=>printRows(p,captions,["6002","6002"]));
});
test("短名必须唯一匹配原品名规格；不使用货号猜测",()=>{
  assert.throws(()=>printRows(pilot(m),captions.slice(1)));
  assert.throws(()=>printRows(pilot(m),[...captions,captions[0]]));
  assert.throws(()=>printRows(pilot(m,{flags:["review"]}),captions));
  assert.throws(()=>printRows({...pilot(m),resolve:()=>({state:"removed"})},captions));
});
test("冲突及库存不足只列入核对清单，禁止单独出签",()=>{
  const p=pilot(m,l);
  const hold=[captions[0],{...captions[1],hold:"核对单位"}];
  assert.equal(printRows(p,hold)[0].scene,null);
  assert.throws(()=>printRows(p,hold,["6002"]));
  assert.equal(printRows(pilot({...m,flags:["stock"]},l),captions)[1].scene,null);
});
