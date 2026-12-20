import {createServer} from "node:http";
import {randomBytes,randomInt} from "node:crypto";
import {readFile} from "node:fs/promises";
import {createInterface} from "node:readline";
import {pathToFileURL} from "node:url";
import {spawn} from "node:child_process";
import {ownerDesk} from "./checkout_owner.mjs";
import {defaults,validate} from "./checkout_banners.mjs";
import {bannerStore,localFolder} from "./checkout_banner_store.mjs";
import {couponStore,operate} from "./checkout_coupon_store.mjs";

const files = new Map([
  ["/coupons.mjs", ["checkout_coupons.mjs","text/javascript"]],
  ["/coupon-ui.mjs", ["checkout_coupon_ui.mjs","text/javascript"]],
  ["/banners.mjs", ["checkout_banners.mjs","text/javascript"]],
  ...["snack","food","care"].map(key=>["/"+key+".jpg",["../miniprogram/banners/"+key+".jpg","image/jpeg"]]),
  ["/", ["checkout_desk.html","text/html"]],
  ["/desk.css", ["checkout_desk.css","text/css"]],
  ["/desk.js", ["checkout_desk.js","text/javascript"]],
  ["/brand.png", ["../miniprogram/brand.png","image/png"]],
  ["/gift.jpg", ["shelf_share_gift.jpg","image/jpeg"]]
]);
export function startDesk(now = Date.now, pairing = null, storage = null, coupons = null) {
  const desk = ownerDesk("local-owner");
  const cookie = "petstarP1";
  let pending, session, failure;
  let banners=defaults(), version=0;
  function finish(attempt,reason) {
    if (pending!==attempt) return false;
    pending = null;
    clearTimeout(attempt.timeout);
    attempt.controller.abort();
    if (reason || attempt.until<=now()) {
      failure={id:attempt.id,reason:reason||"expired"};
      return false;
    }
    session = {id:attempt.id,until:now()+15*60_000};
    return true;
  }
  function confirm(code) {
    if (pairing || !pending || pending.code!==code) return false;
    return finish(pending);
  }
  async function waitForPhone(attempt) {
    const {code,until}=attempt;
    const requestId=randomBytes(24).toString("hex");
    try {
      const reply=await pairing.exchange({requestId,code,until},attempt.controller.signal);
      if (reply?.requestId!==requestId || reply.code!==code || reply.until!==until)
        return finish(attempt,"offline");
      finish(attempt,reply.choice==="approve" ? null : "rejected");
    } catch { finish(attempt,"offline"); }
  }
  const server = createServer(async (req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy","default-src 'self'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader("Referrer-Policy","no-referrer");
    const send = (status,body={})=>{
      res.writeHead(status,{"Content-Type":"application/json; charset=utf-8"});
      res.end(JSON.stringify(body));
    };
    try {
      const host = "127.0.0.1:"+server.address().port;
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== "http://"+host))
        return send(403);
      if (req.method === "GET" && files.has(req.url)) {
        const [name,type] = files.get(req.url);
        const data = await readFile(new URL(name,import.meta.url));
        res.writeHead(200,{"Content-Type":type});
        return res.end(data);
      }
      if (req.method !== "POST" || req.headers.origin !== "http://"+host || req.headers["x-desk"] !== "1")
        return send(403);
      const id = /(?:^|; *)petstarP1=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || "")?.[1];
      const authorized = session && session.id===id && session.until>now();
      if (req.url === "/login" && !authorized) {
        if (pending && pending.until > now() && pending.id !== id) return send(409);
        if (pending) finish(pending,"expired");
        failure=null;
        const attempt=pending={id:randomBytes(32).toString("hex"),code:String(randomInt(100000,1000000)),
          until:now()+90_000,controller:new AbortController()};
        attempt.timeout=setTimeout(()=>finish(attempt,"expired"),90000).unref();
        res.setHeader("Set-Cookie",cookie+"="+pending.id+"; HttpOnly; SameSite=Strict; Path=/; Max-Age=1000");
        if (pairing) void waitForPhone(attempt);
        return send(200,{code:attempt.code,mobile:!!pairing});
      }
      if (req.url === "/logout") {
        if (id===session?.id) session=null;
        if (pending && id===pending.id) finish(pending,"expired");
        res.setHeader("Set-Cookie",cookie+"=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0");
        return send(200);
      }
      if (!authorized) return send(403,{mobile:!!pairing,reason:id && id===failure?.id ? failure.reason : undefined});
      if(req.url==="/banners") return send(200,storage?{...storage.read(),persistent:true}:{items:banners,version});
      if(req.url==="/banners/save" || (coupons && req.url==="/coupons")) {
        const chunks=[];
        let bytes=0;
        for await(const chunk of req) {
          bytes+=chunk.length;
          if(bytes>2500000) return send(413);
          chunks.push(chunk);
        }
        let draft;
        try { draft=JSON.parse(Buffer.concat(chunks).toString()); } catch { return send(400); }
        if(session?.id!==id || session.until<=now()) return send(403);
        if(req.url==="/coupons")return send(...(typeof coupons==="function"?await coupons(draft||{},now()):operate(coupons,draft||{},now())));
        if(!draft || (!storage && draft.version!==version)) return send(409);
        const error=validate(draft.items);
        if(error) return send(400,{error});
        if(storage){
          const saved=await storage.save(draft);
          return saved===null?send(409):send(200,{version:saved});
        }
        banners=draft.items;
        return send(200,{version:++version});
      }
      if (req.url === "/overview") return send(200,{...desk("local-owner",{action:"overview"}),remaining:session.until-now()});
      return send(404);
    } catch { send(500); }
  });
  server.listen(0,"127.0.0.1");
  server.once("close",()=>{ if (pending) finish(pending,"expired"); });
  return {server,confirm};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const {server,confirm} = startDesk(Date.now,null,bannerStore(localFolder),couponStore());
  server.once("listening",()=>{
    const url = "http://127.0.0.1:"+server.address().port+"/";
    console.log("宠速星 · 本机模拟后台",url);
    console.log("仅输入自己浏览器中显示的确认数字，按回车登录。关闭此窗口可停止服务。");
    if (process.platform==="win32" && process.argv[2]==="--open")
      spawn("explorer.exe",[url],{windowsHide:true,stdio:"ignore"}).on("error",()=>console.log("请手动打开上方地址"));
    const terminal=createInterface({input:process.stdin,output:process.stdout});
    terminal.on("line",value=>console.log(confirm(value.trim())?"已确认，请返回浏览器":"数字不匹配或已过期，请重新申请。"));
    terminal.on("close",()=>server.close());
  });
}
