// Server-only. A conditional create serializes concurrent requests across instances.
// Slots count backwards so a single sorted listing returns the newest snapshot.
const {createHash} = require("node:crypto");
const {caller} = require("./shelf_caller.cjs");
const {accept} = require("./shelf_wish_queue.cjs");
const hash = s => createHash("sha256").update(s).digest("hex");
const day = at => Math.floor((at + 28800000) / 86400000);
const prefix = "shelfLimits/v1/";
const pad = n => String(n).padStart(2,"0");
function check(value) { if (!value) throw Error("quota unavailable"); }

function storage(cfg) {
  const COS = require("cos-nodejs-sdk-v5");
  const {TENCENTCLOUD_SECRETID:SecretId,TENCENTCLOUD_SECRETKEY:SecretKey,
    TENCENTCLOUD_SESSIONTOKEN:SecurityToken,TENCENTCLOUD_REGION:Region} = process.env;
  const [base,Bucket] = cfg.bucket.split(".");
  check(SecretId && SecretKey && SecurityToken && Region && base==="cloud://"+cfg.env &&
    /^[a-z0-9-]+$/.test(Bucket));
  const client = new COS({SecretId,SecretKey,SecurityToken,RetryTimes:0,Timeout:1500});
  return {
    async latest(Prefix) {
      const list = await client.getBucket({Bucket,Region,Prefix,MaxKeys:1});
      check(Array.isArray(list.Contents));
      if (!list.Contents.length) return [];
      const {Key,Size} = list.Contents[0];
      check(Key.startsWith(Prefix) && /^(0[1-9]|10)\.json$/.test(Key.slice(Prefix.length)) &&
        Number(Size)>0 && Number(Size)<2048);
      const data = await client.getObject({Bucket,Region,Key});
      const rows = JSON.parse(data.Body.toString());
      check(Array.isArray(rows) && Key===Prefix+pad(11-rows.length)+".json");
      return rows;
    },
    async create(Key,rows) {
      try {
        const result=await client.putObject({Bucket,Region,Key,Body:Buffer.from(JSON.stringify(rows)),
          Headers:{"x-cos-forbid-overwrite":"true"}});
        check(result.statusCode===200);
        return true;
      } catch (e) {
        if (e.statusCode===409) return false;
        throw e;
      }
    }
  };
}
async function reserve(store,user,key,now) {
  const today = day(now);
  async function load(date) {
    const folder = prefix+hash(user+":"+date)+"/";
    const rows = await store.latest(folder);
    check(rows.length<=10 && rows.every(row=>/^wish-[a-f0-9]{32}$/.test(row.key) &&
      Number.isSafeInteger(row.at) && day(row.at)===date));
    return {folder,rows};
  }
  const recent = (now+28800000)%86400000 < 60000 ? (await load(today-1)).rows : [];
  for (let attempt=0;attempt<3;attempt++) {
    const {folder,rows} = await load(today);
    const history = rows.concat(recent);
    const retry = history.find(row=>row.key===key);
    if (retry) return {at:retry.at};
    if (rows.length>=10) return {limited:"day"};
    if (history.filter(row=>row.at>now-60000).length>=2) return {limited:"minute"};
    if (await store.create(folder+pad(10-rows.length)+".json",[...rows,{key,at:now}])) return {at:now};
  }
  throw Error("contention");
}
exports.reserve = reserve;

exports.submit = async (cfg,cloud,event,context,now=Date.now(),getStore=storage) => {
  const user = caller(cfg,cloud,context);
  if (!user || cfg.access!=="customers") return {denied:true};
  const channel = {
    getWXContext:()=>cloud.getWXContext(),
    downloadFile:opts=>cloud.downloadFile(opts),
    async uploadFile({cloudPath,fileContent}) {
      const row=JSON.parse(fileContent.toString());
      const quota=await reserve(getStore(cfg),user,row.id,now);
      if (quota.limited) throw quota;
      row.at=quota.at;
      return cloud.uploadFile({cloudPath,fileContent:Buffer.from(JSON.stringify(row))});
    }
  };
  try { return await accept(cfg,channel,event,context,now); }
  catch (e) {
    if (e?.limited==="day" || e?.limited==="minute") return {id:event.id,limited:e.limited};
    throw e;
  }
};

// Empty management invocation only: verify real private storage and collision handling.
// Neither the key nor the contents can be supplied by a client.
async function probe(store) {
  const folder=prefix+"probe/";
  const key=folder+"10.json";
  const sample=[{version:1}];
  if (!(await store.latest(folder)).length) await store.create(key,sample);
  check(!await store.create(key,sample));
  check((await store.latest(folder))[0]?.version===1);
}
exports.main = async (event,context) => {
  try {
    const cloud = require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    const cfg=require("./customer.json");
    if (!cloud.getWXContext().OPENID && !Object.keys(event||{}).length) {
      try { await probe(storage(cfg)); }
      catch (err) {
        const status=Number(err?.statusCode);
        return {unavailable:true,probe:[400,401,403,404,409].includes(status)?status:
          err?.code==="MODULE_NOT_FOUND"?"module":err?.message==="quota unavailable"?"check":"storage"};
      }
      return {denied:true};
    }
    return await exports.submit(cfg,cloud,event,context);
  } catch { return {unavailable:true}; }
};
