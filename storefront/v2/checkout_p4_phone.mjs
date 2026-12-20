import assert from "node:assert/strict";
import {mkdir,mkdtemp,readFile,writeFile} from "node:fs/promises";
import {fileURLToPath,pathToFileURL} from "node:url";
import {join,dirname} from "node:path";
import {defaults} from "./checkout_banners.mjs";
import {demo} from "./checkout_banners_phone.mjs";
import {withWorkbench} from "./checkout_phone.mjs";

const load=name=>readFile(new URL(name,import.meta.url),"utf8");
export async function orderDemo(){
  const terms={start:1,useStart:1,end:4102444800000,useEnd:4102444800000,
    stack:true,paused:false,show:true,per:1,limit:100,cap:0};
  const files=await withWorkbench(await demo(defaults(),[
    {...terms,id:1,type:"minus",value:1000,min:8000},
    {...terms,id:2,type:"rate",value:90,min:10000,cap:2000}
  ]),`module.exports=async action=>action==="access"?{owner:true}:
    action==="overview"?{demo:true,orders:[]}:{denied:true};`);
  const project=JSON.parse(files.get("project.config.json"));
  assert(project.appid==="touristappid"&&!files.has("mini/owner.png"));
  project.projectname="宠速星 P4 本机结算演练";
  files.set("project.config.json",JSON.stringify(project));
  const app=JSON.parse(files.get("mini/app.json"));
  app.pages.push("pages/orders");
  files.set("mini/app.json",JSON.stringify(app));
  files.set("mini/pages/orders.json",JSON.stringify({navigationStyle:"default",navigationBarTitleText:"到店结算 · 演练",
    enableShareAppMessage:false,enableShareTimeline:false}));
  files.set("mini/checkout_p4.js",await load("checkout_p4.js"));
  function edit(key,from,to){
    const name="mini/"+key,source=files.get(name);
    assert.equal(source.split(from).length,2,key+" missing anchor: "+from);
    files.set(name,source.replace(from,()=>to));
  }
  // Only this tourist bundle exposes both actors. The wallet and service share one process.
  edit("source.js","petstar:p2:scan-demo:v1","petstar:p4:order-demo:v1");
  edit("demo_wallet.js","const best=quote(total,wallet(),user,Date.now());",`
  const available=wallet().map(c=>({...c,tickets:c.tickets.slice(session.held(user,c.id))}));
  const best=quote(total,available,user,Date.now());`);
  edit("demo_wallet.js","const activeCount=now<c.useEnd?count:0;",`
    const reserved=session.held(user,c.id);
    const activeCount=now<c.useEnd?Math.max(0,count-reserved):0;`);
  edit("demo_wallet.js",'?"已过期":"可使用"','?"已过期":reserved?"演练已占 "+reserved+" 张":"可使用"');
  files.set("mini/demo_wallet.js",files.get("mini/demo_wallet.js").replaceAll("petstar:p3:local:wallet","petstar:p4:demo:wallet")+`
const batch={at:Date.now(),revision:"sample-1",find:require("./sample").find};
const session=require("./checkout_p4").rehearsal({owner:"seller",catalog:()=>batch,wallet,quote,cents});
module.exports.seller=e=>session.handle("seller",e);
module.exports.buyer=e=>session.handle(user,e);
`);
  await installEntries(files,false);
  for(const [key,body] of files)if(key.endsWith(".js"))new Function(body);
  assert([...files.values()].reduce((size,v)=>size+Buffer.byteLength(v),0)<2*1024*1024);
  return files;
}

export async function installEntries(files,cloud){
  files.set("mini/order_call.js",cloud?'module.exports=require("./desk");':`
const {seller,buyer}=require("./demo_wallet");
module.exports=async(action,data={},owner=false)=>{
  if(action==="access")return {owner,customer:!owner};
  const response=(owner?seller:buyer)({action,...data});
  if(response.error)throw Error(response.error);
  return response;
};`);
  files.set("mini/order_view.js",await load("checkout_p4_page.js"));
  files.set("mini/pages/orders.js",await load("checkout_p4_cloud_page.js"));
  for(const ext of ["wxml","wxss"])files.set("mini/pages/orders."+ext,await load("checkout_p4_page."+ext));
  files.set("mini/pick_cart.js",await load("checkout_p4_cart.js"));
  files.set("mini/app.wxss",files.get("mini/app.wxss")+"\n"+await load("checkout_p4_cart.wxss"));
  function edit(key,from,to){
    const path="mini/"+key,source=files.get(path);
    assert.equal(source.split(from).length,2,key);
    files.set(path,source.replace(from,()=>to));
  }
  edit("pages/workbench.wxml",'<view class="future">代客选货 · P4 开放　　暂停发券 · P3 开放</view>',
    '<button bindtap="pick">代客选货</button>');
  edit("pages/workbench.js","  async onShow() {",`  pick(){if(this.data.ready)wx.navigateTo({url:"/pages/orders?mode=pick"});},
  async onShow() {`);
  const source=cloud?"result.orders":'require("../demo_wallet").seller({action:"history"}).orders';
  edit("pages/workbench.js","const paid = result.orders.filter",`result.orders=${source}.map(o=>{
        const d=new Date(o.createdAt);
        return {id:o.id,time:d.getHours()+":"+String(d.getMinutes()).padStart(2,"0"),
          status:({paid:"已收款",pending:"待付款",changed:"已失效",expired:"已过期",cancelled:"已取消"})[o.status],
          channel:o.assisted?"代客选货":"顾客自选",total:o.bill.due,
          name:o.bill.lines.map(l=>l.name+" "+l.spec+" × "+l.qty).join("、"),
          qty:o.bill.lines.reduce((n,l)=>n+l.qty,0)};
      });
      const paid = result.orders.filter`);
  edit("pages/workbench.wxml","已收款合计","模拟付款合计");
  for(const page of ["js","wxml"]){
    const path="mini/pages/workbench."+page;
    files.set(path,files.get(path).replaceAll("已收款","模拟已付").replaceAll("已退款","已取消"));
  }
  edit("pages/workbench.wxml","{{item.spec}} × {{item.qty}}","共 {{item.qty}} 件");
  const cart=files.get("mini/pages/cart.wxml");
  const side=cart.indexOf('  <view class="scan-strip">'),end=cart.indexOf('  <block wx:if="{{scanItem}}">');
  assert(side>=0&&end>side);
  edit("pages/cart.wxml",cart.slice(side,end),await load("checkout_p4_cart.wxml")+"\n");
  edit("pages/cart.wxml",'    <button bindtap="copy"',`    <button bindtap="checkout" loading="{{paying}}" disabled="{{walletPending || walletFailed || checking || pending || paying || !count}}">去结算 · 模拟</button>
    <button bindtap="copy"`);
  edit("pages/cart.js","  async copy() {",'  ...require("../pick_cart"),\n  async copy() {');
  edit("pages/cart.js","  onHide() {","  onHide() { this.closePick();");
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const files=await orderDemo();
  const folder=await mkdtemp(fileURLToPath(new URL("../../outputs/checkout_p4_demo_",import.meta.url)));
  for(const [key,data] of files){
    assert((key==="project.config.json"||key.startsWith("mini/"))&&!key.includes(".."));
    const file=join(folder,key);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,data,{flag:"wx"});
    assert((await readFile(file)).equals(Buffer.from(data)));
  }
  console.log("仅微信开发者工具本机演练，未上传",folder);
}
