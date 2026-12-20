// Shared integer-cent rules for the local desk and isolated simulator only.
export function cents(value) {
  const text=String(value).trim();
  if(!/^\d{1,7}(?:\.\d{1,2})?$/.test(text))return NaN;
  const [whole,fraction=""]=text.split(".");
  return Number(whole)*100+Number(fraction.padEnd(2,"0"));
}
export function money(n){return "¥"+(n/100).toFixed(2);}
export function label(c){
  const min=c.min?"满"+c.min/100:"";
  if(c.type==="rate")return min+"打"+c.value/10+"折";
  return (min||"无门槛")+"减"+c.value/100+"元";
}
export function timeText(ms){return new Date(ms+28800000).toISOString().slice(0,16).replace("T"," ");}
export function validateTerms(c){
  const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
  if(!c||!["rate","minus","cash"].includes(c.type))return "请选择券种";
  if(!integer(c.min,0,999999999)||!integer(c.value,1,999999999)||!integer(c.cap,0,999999999))return "请核对金额，最多两位小数";
  if(c.type==="rate" && (c.value>99 || !c.cap))return "请输入 0.1–9.9 折和优惠封顶金额";
  if(c.type!=="rate"&&c.cap)return "固定减免券无需封顶";
  if(c.type==="minus" && c.min<=c.value)return "满减门槛要高于减免金额";
  if(c.type==="cash" && c.min)return "无门槛券不能设置门槛";
  if(!integer(c.limit,1,10000)||!integer(c.per,1,c.limit))return "总量为 1–10000 张，每人限领不能超过总量";
  if(typeof c.stack!=="boolean"||typeof c.show!=="boolean")return "请核对叠加及展示设置";
  if(![c.start,c.end,c.useStart,c.useEnd].every(t=>integer(t,1,8640000000000))||
    c.start>=c.end||c.useStart>=c.useEnd||c.end>c.useEnd)return "请核对起止时间，领券结束不能晚于使用截止";
  return "";
}
export function claimStatus(c,user,now){
  if(c.paused)return "已暂停";
  if(now<c.start)return "未开始";
  if(now>=c.end)return "已结束";
  if(c.tickets.length>=c.limit)return "已领完";
  if(c.tickets.filter(t=>t.user===user).length>=c.per)return "已达限领";
  return "";
}
export function claim(c,user,now){
  if(!user)return "缺少模拟身份";
  const reason=claimStatus(c,user,now);
  if(reason)return reason;
  c.tickets.push({user,at:now});
  return "";
}
export function quote(total,items,user,now){
  if(!Number.isSafeInteger(total)||total<1||total>999999999)throw Error("金额超出模拟范围");
  const eligible=items.filter(c=>user && c.useStart<=now&&now<c.useEnd&&c.tickets.some(t=>t.user===user));
  let best={due:total,lines:[]};
  function tryPair(pair){
    let due=total;
    const lines=[];
    for(const c of pair){
      if(due<c.min)return;
      const off=c.type==="rate"?Math.min(c.cap,due-Math.floor((due*c.value+50)/100)):c.value;
      const saved=Math.min(off,due-1);
      if(saved<=0)return;
      lines.push({id:c.id,label:label(c),saved});
      due-=saved;
    }
    if(due<best.due)best={due,lines};
  }
  const rank={rate:0,minus:1,cash:2};
  eligible.sort((a,b)=>rank[a.type]-rank[b.type]||a.useEnd-b.useEnd);
  for(const a of eligible)tryPair([a]);
  for(const a of eligible)for(const b of eligible)
    if(a.stack&&b.stack&&rank[a.type]<rank[b.type])tryPair([a,b]);
  return best;
}
