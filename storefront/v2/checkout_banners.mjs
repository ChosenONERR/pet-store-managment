// P3 local preview. No customer publishing endpoint.
export const targets = {gift:"本期到店礼",snack:"零食时间",food:"猫狗主粮",care:"清洁护理"};
export const searches = {snack:"零食",food:"主粮",care:"清洁"};
export const destination = (key,keyword)=>key==="gift"?"到店礼 · 领取说明":"全部商品 · 搜索「"+(keyword||searches[key])+"」";
export function defaults() {
  return Object.keys(targets).map(key=>({key,target:key,image:"",start:"",end:""}));
}
function instant(value) {
  if(typeof value!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return NaN;
  const utc = Date.parse(value+":00Z");
  return Number.isFinite(utc) && new Date(utc).toISOString().slice(0,16)===value ? utc-28800000 : NaN;
}
export function validate(items) {
  const keys=new Set(Object.keys(targets));
  if(!Array.isArray(items)||items.length!==keys.size) return "请保留原有四个轮播位";
  for(const row of items) {
    if(!row || !keys.delete(row.key) || Object.keys(row).some(k=>!["key","target","start","end","image","keyword"].includes(k)) ||
        typeof row.target!=="string" || !Object.hasOwn(targets,row.target)) return "请选择预设入口";
    if(row.keyword!==undefined && (row.target==="gift" || typeof row.keyword!=="string" ||
      row.keyword!==row.keyword.trim() || !row.keyword || row.keyword.length>30 ||
      /[\x00-\x1f\x7f]|:\/\//.test(row.keyword)))return "请填写 1–30 字的商品搜索词，不支持链接";
    if(row.key==="gift" && (row.target!=="gift" || row.start!=="" || row.end!=="")) return "到店礼需保留原入口并常驻";
    if(typeof row.image!=="string" || row.image.length>600000 ||
      (row.image && ((row.image.length-23)%4!==0 || !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/.test(row.image) ||
        !atob(row.image.slice(23)).endsWith("\xff\xd9")))) return "请更换图片";
    if([row.start,row.end].some(t=>t!==""&&!Number.isFinite(instant(t)))) return "请填写有效时间";
    if(row.start && row.end && row.start>=row.end) return "结束时间须晚于开始时间";
  }
  return "";
}
export function status(row,now) {
  if(row.start && now<instant(row.start)) return "待展示";
  if(row.end && now>=instant(row.end)) return "已结束";
  return "展示中";
}
export function visible(items,now) {
  return (validate(items)?defaults():items).filter(row=>status(row,now)==="展示中");
}
