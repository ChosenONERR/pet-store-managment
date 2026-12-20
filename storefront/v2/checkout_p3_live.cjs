// P3 reuses the P1 identity and phone approval checks under its own policy.
exports.main=async(event,context)=>{
  const login=require("./login.cjs").main;
  const wallet=["wallet","take"].includes(event?.action);
  if(!wallet&&event?.action!=="banners")return login(event,context);
  const access=await login({action:"access"},context);
  if(!access?.owner)return access;
  const p=require("./policy.json");
  const cloud=require("wx-server-sdk");
  try {
    if(wallet){
      if(!p.coupons)return {denied:true};
      const col=cloud.database().collection("checkout_p3_coupon01");
      const row=(await col.where({_id:"trial"}).get()).data[0];
      const state=row?JSON.parse(Buffer.from(row.payload,"base64").toString()):{version:0,items:[]};
      if(event.action==="take"){
        const c=state.items.find(x=>x.id===event.id);
        if(!c?.show||event.version!==state.version)return {error:"活动已变化，请刷新"};
        const error=(await import("./checkout_coupons.mjs")).claim(c,"A",Date.now());
        if(error)return {error};
        const rev=String(++state.version);
        const payload=Buffer.from(JSON.stringify(state)).toString("base64");
        if(payload.length>5800||Date.now()>=p.start+7200000)return {error:"验收已到上限"};
        const r=await col.where({_id:"trial",rev:row.rev}).update({data:{payload,rev}});
        if(r.stats.updated!==1)return {error:"活动已变化，请刷新"};
      }
      return state;
    }
    const root=p.bucket+"/"+p.folder.slice(0,-6);
    const file=await cloud.downloadFile({fileID:root+"home/active.json"});
    const {batch,items}=JSON.parse(file.fileContent.toString());
    const keys=new Set(["gift","food","snack","care"]);
    if(!/^[a-f0-9]{32}$/.test(batch)||!Array.isArray(items)||items.length!==4)throw Error();
    const slides=items.map(({key,target,from,until,custom,keyword})=>{
      if(!keys.delete(key)||!["gift","food","snack","care"].includes(target)||
        !Number.isSafeInteger(from)||(until!==null&&(!Number.isSafeInteger(until)||until<=from))||
        (key==="gift"&&(target!=="gift"||from!==0||until!==null)))throw Error();
      return {key,target,from,until,...(keyword?{keyword}:{}),src:custom?root+"images/"+batch+"/"+key+".jpg":"/banners/"+key+".jpg"};
    });
    const custom=slides.filter(s=>s.src.startsWith("cloud://"));
    if(custom.length){
      const {fileList}=await cloud.getTempFileURL({fileList:custom.map(s=>s.src)});
      for(const slide of custom){
        const url=fileList.find(f=>f.fileID===slide.src)?.tempFileURL;
        if(!/^https:\/\//.test(url))throw Error();
        slide.src=url;
      }
    }
    return Date.now()<p.start+7200000?{slides}:{denied:true};
  }catch {return {unavailable:true};}
};
