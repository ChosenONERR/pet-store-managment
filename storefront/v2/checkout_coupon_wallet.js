// Offline only: one simulated shopper per local developer-tools storage area.
const user="demo";
function signature({show,paused,...terms}){return JSON.stringify(terms);}
function wallet(){
  const saved=wx.getStorageSync("petstar:p3:local:wallet")||{};
  return campaigns.map(c=>{
    const entry=saved[c.id];
    const tickets=entry?.terms===signature(c)&&Array.isArray(entry.tickets)?entry.tickets:[];
    return {...c,tickets};
  });
}
function list(){
  const now=Date.now();
  return wallet().map(c=>{
    const status=claimStatus(c,user,now);
    const count=c.tickets.filter(t=>t.user===user).length;
    const activeCount=now<c.useEnd?count:0;
    const visible=c.show&&!c.paused&&now>=c.start&&now<c.end&&(activeCount||!status);
    return {id:c.id,title:label(c),status,available:!status&&c.show,count,activeCount,visible,
      terms:(c.stack?"可叠加":"不可叠加")+(c.cap?" · 最高减 "+money(c.cap):"")+" · 每人限领 "+c.per+" 张",
      time:timeText(c.useStart)+" 至 "+timeText(c.useEnd),
      state:now<c.useStart?"待生效":now>=c.useEnd?"已过期":"可使用"};
  });
}
function take(id){
  const items=wallet(),c=items.find(item=>item.id===id);
  if(!c?.show)return "当前不可领取";
  const error=claim(c,user,Date.now());
  if(error)return error;
  const saved={};
  for(const item of items)saved[item.id]={terms:signature(campaigns.find(t=>t.id===item.id)),tickets:item.tickets};
  wx.setStorageSync("petstar:p3:local:wallet",saved);
  return "已模拟领取";
}
function badge(rows){
  return rows.reduce((n,c)=>n+c.activeCount,0);
}
function summary(){
  const rows=list(),count=badge(rows);
  const cards=rows.filter(c=>c.visible).map(c=>({id:c.id,title:c.title,claimed:c.count>0}));
  if(!cards.length&&count)cards.push({id:0,title:"查看已领优惠券",claimed:true});
  if(!cards.length)return null;
  const moving=cards.length>1;
  return {count,cards,groups:moving?[0,1]:[0],width:moving?cards.length*90:100,duration:moving?cards.length*12:0};
}
function estimate(value){
  const total=cents(value);
  if(!total)return null;
  const best=quote(total,wallet(),user,Date.now());
  return best.lines.length?{due:money(best.due),saved:total-best.due,lines:best.lines.map(l=>({label:l.label,amount:money(l.saved)}))}:null;
}
function bill(result){
  const base={...result,couponLines:[],productSavings:result.savings};
  if(!result.count||result.pending)return base;
  const discount=estimate(result.total);
  if(!discount)return base;
  return {...base,total:discount.due.slice(1),couponLines:discount.lines,
    savings:((Math.round(Number(result.savings)*100)+discount.saved)/100).toFixed(2)};
}
module.exports={summary,badge,list,take,estimate,bill};
