import {money,cents,label,timeText,claimStatus,validateTerms,quote} from "./coupons.mjs";
function node(tag,text=""){
  const el=document.createElement(tag);
  el.textContent=text;
  return el;
}
export function couponEditor($,lock){
  const form=$("#offer"),fields=form.elements,list=$("#couponList"),actor=$("#actor");
  const message=text=>$("#couponMessage").textContent=text;
  let items=[],version=0,epoch=0,busy=false;
  function terms(){
    const type=fields.type.value;
    const when=k=>Date.parse(fields[k].value+":00+08:00");
    return {type,value:type==="rate"?cents(fields.value.value)/10:cents(fields.value.value),
      min:type==="cash"?0:cents(fields.min.value),cap:type==="rate"?cents(fields.cap.value):0,
      stack:fields.stack.checked,show:fields.show.checked,limit:Number(fields.limit.value),per:Number(fields.per.value),
      start:when("start"),end:when("end"),useStart:when("useStart"),useEnd:when("useEnd")};
  }
  function setType(){
    const rate=fields.type.value==="rate",cash=fields.type.value==="cash";
    fields.min.parentElement.hidden=fields.min.disabled=cash;
    fields.cap.parentElement.hidden=fields.cap.disabled=!rate;
    fields.value.value=rate?"9":"5";
    fields.value.step=fields.value.min=rate?"0.1":"0.01";
    fields.value.max=rate?"9.9":"9999999.99";
    fields.min.value=rate?"0":"80";
    $("#valueTitle").textContent=rate?"折数（如 9 表示九折）":"减免（元）";
    preview();
  }
  function preview(){
    const c=terms();
    $("#couponTitle").textContent=validateTerms(c)||label(c);
  }
  fields.type.onchange=setType;
  form.oninput=preview;
  $("#newCoupon").onclick=()=>{
    form.reset();
    form.hidden=false;
    const now=Date.now();
    for(const k of ["start","end","useStart","useEnd"])
      fields[k].value=timeText(now+(/end/i.test(k)?7*86400000:0)).replace(" ","T");
    setType();
    fields.type.focus();
  };
  $("#cancelCoupon").onclick=()=>form.hidden=true;
  form.onsubmit=e=>{
    e.preventDefault();
    const c=terms();
    if(validateTerms(c))return message(validateTerms(c));
    request("create",{terms:c});
  };
  function calculate(){
    const total=cents($("#amount").value),box=$("#bestQuote");
    box.replaceChildren();
    if(!total)return box.append("请输入有效金额");
    const best=quote(total,items,actor.value,Date.now());
    for(const line of best.lines)box.append(node("div",line.label+"  −"+money(line.saved)));
    if(!best.lines.length)box.append(node("small","暂无可用的已领券"));
    box.append(node("strong","预计实付 "+money(best.due)));
  }
  function render(){
    list.replaceChildren();
    if(!items.length)list.append(node("p","还没有活动。新建一张券，再选择模拟顾客试领。"));
    for(const c of [...items].reverse()){
      const card=node("article"),head=node("div"),tools=node("div"),log=node("details");
      card.className="sheet";
      head.className=tools.className="tools";
      const reason=claimStatus(c,actor.value,Date.now());
      head.append(node("strong",label(c)),node("b","已领 "+c.tickets.length+" / "+c.limit));
      const info=[c.stack?"可叠加":"不可叠加","每人 "+c.per+" 张",c.show?"首页展示":"首页隐藏"];
      if(c.cap)info.push("最高减 "+money(c.cap));
      card.append(head,node("div",info.join(" · ")),
        node("small","领取 "+timeText(c.start)+" 至 "+timeText(c.end)),
        node("small","使用 "+timeText(c.useStart)+" 至 "+timeText(c.useEnd)));
      for(const [action,title] of [["pause",c.paused?"恢复领取":"暂停领取"],["display",c.show?"隐藏入口":"首页展示"],["claim",reason||"试领 · "+actor.value]]){
        const button=node("button",title);
        if(action==="claim"){
          button.className="primary";
          button.disabled=!!reason;
        }
        button.onclick=()=>request(action,{id:c.id,user:actor.value});
        tools.append(button);
      }
      log.append(node("summary","模拟领取记录 · "+c.tickets.length+" 张"));
      for(const ticket of c.tickets)log.append(node("small",timeText(ticket.at)+" · 顾客 "+ticket.user+" · 未核销"));
      card.append(tools,log);
      list.append(card);
    }
    calculate();
  }
  async function request(action,extra={}){
    if(busy)return;
    busy=true;
    const token=epoch;
    try{
      const res=await fetch("/coupons",{method:"POST",headers:{"X-Desk":"1","Content-Type":"application/json"},
        body:JSON.stringify({action,version,...extra}),signal:AbortSignal.timeout(60000)});
      const data=await res.json();
      if(epoch!==token)return;
      if(res.status===403)return lock("请重新登录。");
      if(res.status===404)return message("请使用本机模拟后台 checkout_start.cmd 试用优惠券。");
      if(!res.ok)return message(data.error||"保存失败，请重新载入");
      items=data.items;
      version=data.version;
      if(action==="create")form.hidden=true;
      render();
      message(data.trial?"云端验收 · 手机使用模拟顾客 A，切回首页刷新":data.recovered!==undefined?"正在读取历史版本，请核对本机配置":action==="list"?"仅在本机试领，暂停不影响已领券。":"已保存到本机模拟记录");
    }catch{if(epoch===token)message("连接失败，请重新载入核对。");}
    finally{if(epoch===token)busy=false;}
  }
  actor.onchange=render;
  $("#amount").oninput=calculate;
  const load=()=>request("list");
  $("#refreshCoupons").onclick=load;
  return {load,clear(){
    epoch++;
    busy=false;
    items=[];
    version=0;
    form.hidden=true;
    form.reset();
    actor.value="A";
    $("#amount").value="100";
    list.replaceChildren();
    $("#bestQuote").replaceChildren();
    message("");
  }};
}
