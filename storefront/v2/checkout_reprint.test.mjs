import test from "node:test";
import assert from "node:assert/strict";
import {parseItems,selectRows} from "./checkout_reprint.mjs";

const item={id:"a",name:"猫粮",code:"1028",spec:"1袋",shelf:1,originalPrice:100,discountPrice:79.99};
const bindings=new Map([["1028",{id:"a"}]]);
const pick=(rows,allowed=["a"])=>selectRows(parseItems("1028x2"),{rows},allowed,bindings);
test("补打只使用当前唯一规格、货架和优惠售价",()=>{
  const rows=pick([item]);
  assert.deepEqual(rows.map(p=>p.cents),[7999,7999]);
  assert.equal(pick([{...item,discountPrice:null}])[0].cents,10000);
  assert.equal(rows[0].unit,"袋");
  assert.throws(()=>pick([]),/没有此货号/);
  assert.throws(()=>pick([item,item]),/多个规格/);
  assert.throws(()=>pick([{...item,id:"b"}]),/绑定/);
  assert.throws(()=>pick([item],[]),/绑定/);
  assert.throws(()=>pick([{...item,shelf:2}]),/绑定/);
  assert.throws(()=>pick([{...item,discountPrice:0}]),/售价/);
  assert.throws(()=>selectRows(parseItems("1028x2,5131x1"),{rows:[item,{code:"5131"}]},["a"],bindings),/没有正式码/);
});
test("单张 A4 上限和重复货号检查",()=>{
  assert.equal(parseItems("1028x31,1001x1").size,2);
  for(const invalid of ["","1028x0","1028x33","1028x32,1001x1","1028x2,1028x3","0000x1","../a","1028x1/"])
    assert.throws(()=>parseItems(invalid));
});
