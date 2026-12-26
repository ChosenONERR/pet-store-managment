// Candidate package only. Both the catalogue and the wish queue import this
// caller instead of granting access to every authenticated mini program user.
const {createHash}=require("node:crypto");
const {caller}=require("./original_caller.cjs");
const pair=require("./pair.json");
exports.caller=(cfg,cloud,context)=>{
  const wx=cloud.getWXContext();
  if(!wx||wx.ENV!==cfg.env||cfg.appid!==pair.appid||cfg.env!==pair.env||cfg.access!=="customers")return null;
  const actor=caller(cfg,{getWXContext:()=>wx},context);
  if(!actor)return null;
  return actor===pair.owner||createHash("sha256").update(pair.identityBatch+actor).digest("hex")===pair.guest?actor:null;
};
