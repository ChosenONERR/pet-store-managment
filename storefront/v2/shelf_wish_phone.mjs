import { readFile } from "node:fs/promises";
import { bundle } from "./shelf_private.mjs";

export async function phone(cfg) {
  if (!/^[a-f0-9]{32}$/.test(cfg.batch)) throw Error("batch");
  const {mini}=await bundle(cfg);
  for (const ext of ["js","wxml"]) {
    const name="pages/wish."+ext;
    mini.set("mini/"+name,await readFile(new URL("../miniprogram/"+name,import.meta.url),"utf8"));
  }
  const project=JSON.parse(mini.get("project.config.json"));
  delete project.cloudfunctionRoot;
  project.projectname="星伴心愿单次内测";
  mini.set("project.config.json",JSON.stringify(project));
  mini.set("mini/source.js", mini.get("mini/source.js") + `
let accepted = false;
shelf.submitWish = async ({id,text}) => {
  if (accepted) return {id,rejected:true};
  if (!initialized) {
    wx.cloud.init({env:environment,traceUser:false});
    initialized=true;
  }
  const {result}=await wx.cloud.callFunction({
    name:"shelfWishTrial",data:{batch:"${cfg.batch}",id,text}
  });
  if (result?.denied === true) return {id,rejected:true};
  if (result?.id !== id || result.queued !== true || result.saved !== false ||
      result.notified !== false) throw Error("unconfirmed");
  accepted=true;
  return result;
};
shelf.watchWish = async ({id,receipt}, onStatus) => {
  if (!/^wish-[a-f0-9]{32}$/.test(receipt)) return;
  for (const ms of [5000,10000,15000,20000,25000,30000,30000,30000]) {
    await new Promise(resolve => setTimeout(resolve,ms));
    try {
      const {result}=await wx.cloud.callFunction({
        name:"shelfWishTrial",data:{action:"status",batch:"${cfg.batch}",id,receipt}
      });
      if (result?.denied) break;
      if (result?.id !== id) continue;
      if (result.failed === true || (result.queued === false && result.saved === true && result.notified === true)) {
        onStatus(result);
        return;
      }
    } catch { /* Unavailable receipt is not evidence of failure or delivery. */ }
  }
  onStatus({id,pending:true});
};
`);
  return mini;
}
