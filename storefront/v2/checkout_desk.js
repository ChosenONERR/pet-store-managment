import {targets,searches,destination,status as bannerStatus,validate,visible} from "./banners.mjs";
import {couponEditor} from "./coupon-ui.mjs";
const $ = s => document.querySelector(s);
const coupons=couponEditor($,lock);
const money = cents => "¥" + (cents / 100).toFixed(2);
function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
const sections = [
  ["到店订单","M5 3h14v19l-4-2-3 2-3-2-4 2z M9 9h6 M9 14h4"],
  ["首页管理","M3 10l9-7 9 7v11H3z M9 21v-7h6v7"],
  ["优惠券","M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4z M9 6v2m0 3v2m0 3v2"],
  ["货架价签","M3 3h10l9 9-10 10-9-9z M8 7a1 1 0 1 0 .01 0","P2 · 先试五、六号货架","单品码与可换货号条","先用 A4 打样。更换货号可保留商品码，变更规格须核对。"]
];
let rows = [], status = "全部", generation = 0, timer;
function showSection(index) {
  const [label,,phase,title,body] = sections[index];
  $("nav").querySelectorAll("button").forEach((b,i)=>b.setAttribute("aria-current",i===index));
  $("#title").textContent = label;
  $("#orders").hidden = index !== 0;
  $("#module").hidden = index!==3;
  $("#coupons").hidden=index!==2;
  if(index===2)coupons.load();
  $("#banners").hidden = index!==1;
  stopPlay();
  if(index===1 && !draft) loadSlides();
  if (index===3) {
    $(".note small").textContent = phase;
    $(".note h2").textContent = title;
    $(".note p").textContent = body;
  }
}
sections.forEach(([label,d],i)=>{
  const b = element("button",label);
  b.insertAdjacentHTML("afterbegin",'<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+d+'"/></svg>');
  b.onclick = ()=>showSection(i);
  $("nav").append(b);
});
$(".note button").onclick = ()=>showSection(0);
function showOrder(row) {
  $("#detail").textContent = row.id+" · "+row.status;
  $("#receipt").replaceChildren();
  for (const [key,value] of [["来源",row.channel],["商品",row.name],["规格",row.spec],
    ["单价 × 数量",money(row.price)+" × "+row.qty],["订单金额",money(row.total)]]) {
    const line = element("div",key);
    line.append(element("strong",value));
    $("#receipt").append(line);
  }
  $("dialog").showModal();
}
function render() {
  const query = $("input").value.trim().toLowerCase();
  const list = rows.filter(r=>(status==="全部" || status===r.status) &&
    [r.name,r.id,r.spec].some(x=>x.toLowerCase().includes(query)));
  $("#empty").hidden = !!list.length;
  $("tbody").replaceChildren();
  for (const row of list) {
    const tr = document.createElement("tr");
    const badge = element("b",row.status);
    badge.dataset.state = row.status;
    const link = element("button","查看 ›");
    link.setAttribute("aria-label","查看 "+row.id);
    link.onclick = ()=>showOrder(row);
    const cells = [row.id,row.name+" × "+row.qty,row.channel,money(row.total),"",""].map(x=>element("td",x));
    cells[0].append(element("small",row.time));
    cells[1].append(element("small",row.spec));
    cells[4].append(badge);
    cells[5].append(link);
    tr.append(...cells);
    $("tbody").append(tr);
  }
  for (const b of $("#filters").children) b.setAttribute("aria-pressed",b.textContent===status);
}
$("input").oninput = render;
for (const label of ["全部","待付款","已收款","已退款"]) {
  const button = element("button",label);
  button.onclick = ()=>{status=label;render();};
  $("#filters").append(button);
}
function unlock(data) {
  const returning=!$("#desk").hidden;
  rows = data.orders;
  $("#login").hidden = true;
  $("#desk").hidden = false;
  $("#number").textContent = "";
  const paid = rows.filter(r=>r.status==="已收款");
  $("#stats").replaceChildren();
  for (const [k,v] of [["已收款合计",money(paid.reduce((s,r)=>s+r.total,0))],["已收款",paid.length+" 单"],
    ["待付款",rows.filter(r=>r.status==="待付款").length+" 单"]]) {
    const block = document.createElement("div");
    block.append(element("small",k),element("strong",v));
    $("#stats").append(block);
  }
  if(!returning) showSection(0);
  render();
  clearTimeout(timer);
  timer = setTimeout(()=>lock("登录已过期，请重新确认。"),data.remaining);
}
function lock(hint) {
  coupons.clear();
  clearSlides();
  generation++;
  clearTimeout(timer);
  rows = [];
  status = "全部";
  $("input").value = "";
  $("dialog").close();
  $("#detail").textContent = "";
  for (const s of ["#receipt","#stats","tbody","#number"]) $(s).replaceChildren();
  $("#desk").hidden = true;
  $("#login").hidden = false;
  $("#hint").textContent = hint;
  $("#step").textContent = "登录工作台";
  $("#request").disabled = false;
}
const post = path=>fetch("/"+path,{method:"POST",headers:{"X-Desk":"1"},signal:AbortSignal.timeout(4000)});
async function check(id,until=0) {
  try {
    const res = await post("overview");
    const data = await res.json();
    if (id!==generation) return;
    if (res.ok && data.demo) return unlock(data);
    if (data.reason==="rejected") return lock("手机已拒绝登录。如需登录，请重新申请。");
    if (data.reason==="offline") return lock("未能核实手机确认结果，请重新申请。");
    if (data.reason==="expired") return lock("本次申请已失效，请重新申请。");
    if (!until && data.mobile) return lock("请准备好店主微信，在手机上确认本次登录。");
    if (Date.now()<until) timer=setTimeout(()=>check(id,until),1000);
    else lock(until?"确认超时，请重新申请。":"请保持启动窗口开启，使用本机确认登录。");
  } catch { if(id===generation) lock("连接失败，请重新打开本机启动程序。"); }
}
$("#request").onclick = async ()=>{
  const id = ++generation;
  $("#request").disabled = true;
  try {
    const res = await post("login");
    if (!res.ok) return lock("另一个窗口正在申请，请稍后重试。");
    const data = await res.json();
    if (id!==generation) return;
    $("#step").textContent = data.mobile ? "请在手机上核对数字" : "等待本机确认";
    $("#number").textContent = data.code;
    $("#hint").textContent = data.mobile ? "90 秒内打开小程序 → 购物车 → 店主工作台。两边数字一致再允许登录。" :
      "90 秒内，在刚才的启动窗口输入这 6 位数字并按回车。";
    check(id,Date.now()+90000);
  } catch {lock("未连接，请检查本机启动窗口。");}
};
$("#exit").onclick = async ()=>{
  lock("正在退出…");
  $("#request").disabled = true;
  try { await post("logout"); lock("已退出店主工作台。"); }
  catch { lock("未确认退出，请关闭本机启动窗口。"); }
};
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden && !$("#desk").hidden) check(++generation);
});
let draft, version, selected=0, playback, epoch=0, busy=false, decoding;
let cloudTrial=false,customSearch=false;
const feedback=message=>$("#feedback").textContent=message;
for(const key of Object.keys(targets)) $("#target").add(new Option(destination(key),key));
function clearSlides() {
  cloudTrial=false;
  $("#save").textContent="保存到本机预览";
  epoch++;
  decoding=null;
  stopPlay();
  draft=null;
  busy=false;
  $("#slides").replaceChildren();
  $("#storageHint").textContent="仅本机模拟 · 不影响线上首页";
  syncKeyword({target:"gift"});
  $("#art img").removeAttribute("src");
  $("#upload").value="";
  $("#settings").disabled=$("#save").disabled=true;
  feedback("");
}
function paint(row) {
  $("#art img").src=row.image || "/"+row.key+".jpg";
  $("#giftText").hidden=row.key!=="gift";
  $("#caption").textContent=targets[row.key]+" · 预览";
}
function stopPlay() {
  clearInterval(playback);
  playback=null;
  $("#play").textContent="试看当前轮播";
  if(draft) paint(draft[selected]);
}
function mark() {
  stopPlay();
  feedback(validate(draft)||"草稿未保存");
  drawList();
}
function drawList() {
  $("#slides").replaceChildren();
  draft.forEach((row,i)=>{
    const line=element("div","");
    const pick=element("button",String(i+1).padStart(2,"0")+"　"+targets[row.key]);
    pick.setAttribute("aria-pressed",i===selected);
    pick.append(element("small",bannerStatus(row,Date.now())+" · "+destination(row.target,row.keyword)));
    pick.onclick=()=>selectSlide(i);
    line.append(pick);
    for(const delta of [-1,1]) {
      const move=element("button",delta<0?"↑":"↓");
      move.setAttribute("aria-label",targets[row.key]+(delta<0?"上移":"下移"));
      move.disabled=!draft[i+delta];
      move.onclick=()=>{
        [draft[i],draft[i+delta]]=[draft[i+delta],draft[i]];
        selectSlide(i+delta);
        mark();
      };
      line.append(move);
    }
    $("#slides").append(line);
  });
}
function labelTarget(row){
  for(const option of $("#target").options)
    option.textContent=destination(option.value,option.value===row.target?row.keyword:"");
}
function syncKeyword(row){
  labelTarget(row);
  $("#keywordBox").hidden=row.target==="gift" || (cloudTrial&&!customSearch);
  $("#keyword").value=row.keyword||"";
  $("#keyword").placeholder="默认："+(searches[row.target]||"");
}
$("#keyword").oninput=e=>{
  const row=draft[selected],value=e.target.value.trim();
  if(value)row.keyword=value;
  else delete row.keyword;
  labelTarget(row);
  mark();
};
function selectSlide(i) {
  selected=i;
  stopPlay();
  drawList();
  const row=draft[i], gift=row.key==="gift";
  syncKeyword(row);
  for(const key of ["target","start","end"]) {
    $("#"+key).value=row[key];
    $("#"+key).disabled=gift;
  }
  $("#upload").value="";
  $("#timing").textContent=gift?"到店礼常驻，保留原领取说明。":"北京时间 · 留空表示不限时间";
}
async function loadSlides() {
  if(busy)return;
  if(draft && !confirm("放弃未保存的修改并重新载入？"))return;
  clearSlides();
  const token=epoch;
  busy=true;
  feedback("正在读取轮播…");
  try {
    const res=await post("banners");
    const data=await res.json();
    if(token!==epoch)return;
    if(res.status===403)return lock("请重新登录。");
    if(!res.ok || validate(data.items)) throw Error();
    draft=data.items;
    version=data.version;
    cloudTrial=data.cloudTrial===true;
    customSearch=!!data.customSearch;
    selectSlide(0);
    $("#storageHint").textContent=data.persistent?"本机保存 · 重启后保留，不同步到线上":"临时模拟 · 关闭启动窗口后恢复原版";
    if(cloudTrial){
      $("#storageHint").textContent="店主专属验收 · 发布后重新进入验收版首页查看，不影响线上";
      $("#save").textContent="发布到验收版";
    }
    feedback(data.recovered===undefined?"选择左侧轮播位编辑，图片会按展示区域居中裁切。":
      "最新配置损坏，已回退到"+(data.recovered?"版本 "+data.recovered:"原版轮播")+"。请核对后再保存。");
    $("#settings").disabled=$("#save").disabled=false;
  } catch { if(token===epoch)feedback("读取失败，请重新载入。"); }
  finally { if(token===epoch)busy=false; }
}
$("#reload").onclick=loadSlides;
for(const key of ["target","start","end"]) $("#"+key).onchange=e=>{
  draft[selected][key]=e.target.value;
  if(key==="target"){
    delete draft[selected].keyword;
    syncKeyword(draft[selected]);
  }
  mark();
};
$("#restore").onclick=()=>{
  draft[selected].image="";
  $("#upload").value="";
  mark();
};
$("#upload").onchange=async e=>{
  const file=e.target.files[0], row=draft[selected], token=epoch;
  if(!file)return;
  decoding=file;
  $("#save").disabled=true;
  try {
    if(!["image/png","image/jpeg"].includes(file.type)||file.size>8*1024*1024) throw Error();
    const image=await createImageBitmap(file);
    if(token!==epoch || row!==draft[selected] || file!==e.target.files[0]){ image.close(); return; }
    const canvas=document.createElement("canvas");
    const ratio=Math.min(1,1400/Math.max(image.width,image.height));
    canvas.width=Math.round(image.width*ratio);
    canvas.height=Math.round(image.height*ratio);
    canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
    image.close();
    const value=canvas.toDataURL("image/jpeg",0.85);
    if(value.length>600000 || !value.startsWith("data:image/jpeg;"))throw Error();
    row.image=value;
    mark();
  } catch {
    if(decoding===file){
      e.target.value="";
      feedback("图片无效或过大，已保留之前的图片。请选用较小的 JPG 或 PNG（不超过 8 MB）。");
    }
  } finally {
    if(decoding===file){
      decoding=null;
      $("#save").disabled=busy;
    }
  }
};
$("#play").onclick=()=>{
  if(!draft)return;
  if(playback)return stopPlay();
  if(validate(draft))return feedback(validate(draft));
  let n=0;
  const next=()=>{
    const list=visible(draft,Date.now());
    paint(list[n++%list.length]);
  };
  next();
  $("#play").textContent="停止试看";
  playback=setInterval(next,4800);
};
$("#save").onclick=async()=>{
  if(!draft||busy)return;
  if(validate(draft))return feedback(validate(draft));
  syncKeyword(draft[selected]);
  const token=epoch;
  const body=JSON.stringify({version,items:draft});
  if(cloudTrial)feedback("正在上传并核对验收轮播，请稍候…");
  busy=true;
  $("#save").disabled=true;
  try {
    const res=await fetch("/banners/save",{method:"POST",headers:{"X-Desk":"1","Content-Type":"application/json"},body,signal:AbortSignal.timeout(cloudTrial?120000:8000)});
    const data=await res.json();
    if(token!==epoch)return;
    if(res.status===403)return lock("登录已过期，请重新确认。");
    if(res.status===409)return feedback("另一窗口已修改轮播，请重新载入。");
    if(!res.ok)throw Error();
    const changed=body!==JSON.stringify({version,items:draft});
    version=data.version;
    feedback(changed?"仍有新修改未保存":cloudTrial?"已发布到验收版。手机切到其他页再回首页查看。":"已保存到本机预览，线上首页未变更。");
  } catch {if(token===epoch)feedback("未确认保存，请重新载入核对。");}
  finally {
    if(token===epoch){
      busy=false;
      $("#save").disabled=!!decoding;
    }
  }
};
check(generation);
