// Local source bundles only. No cloud bootstrap, environment loader or deployment.
import {readFile,mkdir,mkdtemp,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";

const access=["checkout_p5_cart_access.mjs","shelf_caller.cjs","checkout_p5_cart_wx.mjs"];
const relay=["checkout_p5_cart_relay.mjs","checkout_p5_notice.mjs"];
const roles={
  order:{files:access,entry:'import {orderEntry as bind} from "./checkout_p5_cart_access.mjs"; export {bind};'},
  timer:{files:access,entry:'import {timerEntry as bind} from "./checkout_p5_cart_access.mjs"; export {bind};'},
  relay:{files:relay,entry:`import {cartNoticeRelay} from "./checkout_p5_cart_relay.mjs";
export const bind=({forward})=>req=>cartNoticeRelay(req,forward);`},
  private:{files:[...access,...relay,"checkout_p5_cart_backend.mjs","checkout_p5_cart_order.mjs",
    "checkout_p5_cart_pay.mjs","checkout_p5_cart_refund.mjs","checkout_p5_wechat.mjs","checkout_p5_reconcile.mjs",
    "checkout_p5_orders.mjs","checkout_coupons.mjs","checkout_unit.js","shelf_reader.mjs",
    "cloud_catalog.mjs","shop_index.mjs"],entry:`import {privateEntry} from "./checkout_p5_cart_access.mjs";
import {cartBackend} from "./checkout_p5_cart_backend.mjs";
export const bind=host=>privateEntry(host,cartBackend(host));`}
};

export async function cartBundle(){
  const files=new Map();
  for(const [role,{entry,files:names}] of Object.entries(roles)){
    const adapter=role==="relay"?"":`import {wxEntry} from "./checkout_p5_cart_wx.mjs";
export const bindWx=host=>wxEntry("${role}",bind,host);
`;
    files.set(role+"/index.mjs",entry+"\n"+adapter);
    for(const name of names)files.set(role+"/"+name,await readFile(new URL(name,import.meta.url),"utf8"));
  }
  const manifest={
    mode:"offline-source-only",deployable:false,ordersEnabled:false,triggerEnabled:false,refundsEnabled:false,
    requiredAccess:{
      order:"checkoutP5CartOrder: mini program, verified members only",
      relay:"POST /p5/cart/notify only; no database or merchant configuration",
      timer:"named timer only; deny clients and HTTP",
      private:"server calls only from order, relay, timer; deny clients and public HTTP",
      collection:"new checkout_p5_cart_*; administrators only"
    },
    requiredAscendingIndex:["kind","value.appid","value.mchid","value.status","value.attempted","value.next"],
    orderCenterIndexes:[
      ["kind","value.appid","value.mchid","value.openid","-value.createdAt","-_id"],
      ["kind","value.appid","value.mchid","-value.createdAt","-_id"],
      ["kind","value.appid","value.mchid","value.out_trade_no"]
    ],
    roles:Object.keys(roles)
  };
  files.set("manifest.json",JSON.stringify(manifest,null,2)+"\n");
  return files;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const files=await cartBundle();
  const outputs=fileURLToPath(new URL("../../outputs/",import.meta.url));
  await mkdir(outputs,{recursive:true});
  const root=await mkdtemp(join(outputs,"checkout_p5_cart_bundle_"));
  for(const role of Object.keys(roles))await mkdir(join(root,role));
  for(const [name,body] of files)await writeFile(join(root,name),body,{flag:"wx"});
  for(const role of Object.keys(roles)){
    const entry=await import(pathToFileURL(join(root,role,"index.mjs")));
    if(typeof entry.bind!=="function")throw Error("联调包入口缺失："+role);
  }
  console.log("本地入口加载通过，未部署："+root);
}
