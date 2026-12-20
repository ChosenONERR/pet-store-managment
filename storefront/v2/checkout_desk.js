const $ = s => document.querySelector(s);
const money = cents => "¥" + (cents / 100).toFixed(2);
function element(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
const sections = [
  ["到店订单","M5 3h14v19l-4-2-3 2-3-2-4 2z M9 9h6 M9 14h4"],
  ["首页管理","M3 10l9-7 9 7v11H3z M9 21v-7h6v7","P3 · 首页轮播","当前为到店礼示例","后续可更换轮播图、调整顺序和设置展示时段。"],
  ["优惠券","M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4z M9 6v2m0 3v2m0 3v2","P3 · 全店活动","满减券、折扣券、无门槛券","模拟版不发券。正式核销以小程序内支付到账为准。"],
  ["货架价签","M3 3h10l9 9-10 10-9-9z M8 7a1 1 0 1 0 .01 0","P2 · 先试五、六号货架","单品码与可换货号条","先用 A4 打样。更换货号可保留商品码，变更规格须核对。"]
];
let rows = [], status = "全部", generation = 0, timer;
function showSection(index) {
  const [label,,phase,title,body] = sections[index];
  $("nav").querySelectorAll("button").forEach((b,i)=>b.setAttribute("aria-current",i===index));
  $("#title").textContent = label;
  $("#orders").hidden = index !== 0;
  $("#module").hidden = !index;
  if (index) {
    $("#module .cover").hidden = index !== 1;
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
  showSection(0);
  render();
  clearTimeout(timer);
  timer = setTimeout(()=>lock("登录已过期，请重新确认。"),data.remaining);
}
function lock(hint) {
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
check(generation);
