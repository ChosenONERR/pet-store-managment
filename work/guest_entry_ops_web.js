'use strict';
(async()=>{
  const el=id=>document.getElementById(id);
  const demo=await guestOpsDemo(guestOps);
  const ui=guestOpsUI.controller({...demo,confirm:q=>window.confirm(q),render});
  const safe=t=>String(t).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  const options=items=>items.map(i=>'<option value="'+i.key+'">'+i.label+'</option>').join('');
  let toast,selected;
  function say(message){
    if(!message)return;
    clearTimeout(toast);el('toast').textContent=message;el('toast').hidden=false;
    toast=setTimeout(()=>{el('toast').hidden=true},3600);
  }
  function tick(){
    for(const node of document.querySelectorAll('[data-until]')){
      const seconds=Math.max(0,Math.ceil((Number(node.dataset.until)-demo.clock())/1000));
      node.textContent=seconds?'剩余 '+Math.floor(seconds/60)+' 分 '+String(seconds%60).padStart(2,'0')+' 秒':'已过期，请刷新';
      if(!seconds)for(const b of node.closest('.row').querySelectorAll('button'))b.disabled=true;
    }
  }
  function row(r,i){
    const choices=r.choices.map(c=>'<button data-act="'+c.key+'" data-index="'+i+'" class="'+
      (['approve','deliver','retry'].includes(c.key)?'primary':c.key==='block'?'danger':'')+'">'+c.label+'</button>').join('');
    return '<article class="row">'+(r.state?'<span class="avatar">'+safe(r.id.slice(1).padStart(2,'0').slice(-2))+'</span>':'')+
      '<div class="meta"><div class="name">'+safe(r.name)+(r.notice?' · '+safe(r.label):'')+'</div><small>'+
      safe(r.time)+(r.state?'':' · #'+r.key)+(r.attempt?' · 请求 #'+r.attempt:'')+'</small>'+
      (r.preview?'<p>'+safe(r.preview)+'</p>':'')+'</div>'+
      (r.until?'<span class="badge gold" data-until="'+r.until+'"></span>':'<span class="badge '+r.tone+'">'+safe(r.badge)+'</span>')+
      (choices?'<div class="line">'+choices+'</div>':'')+'</article>';
  }
  function usage(u){
    return '<section class="usage"><h2>'+u.day+' · 模拟操作量</h2><p>单次演示的内存读写计数，含示例数据。与腾讯云资源点没有换算关系。</p>'+
      [['读取',u.reads],['写入',u.writes],['写入冲突',u.conflicts],['服务异常',u.errors]].map(([name,n])=>
        '<div>'+name+'<b>'+n+'</b></div>').join('')+
      '<p>每天满 '+u.alertAt+' 次读取，生成一次本地提醒。页面停留期间不轮询，倒计时仅在本机更新。</p></section>';
  }
  async function render(v,message){
    el('error').hidden=!!v;el('content').hidden=!v;el('mode').disabled=!v;
    if(!v){el('error').textContent=message;el('state').textContent='状态未知';return}
    const {query:q,active}=v;
    el('state').textContent=!v.enabled?'已紧急停用':active?'暂停放行 · 待核实':'模拟进店已开启';
    const mode=el('mode');mode.className=v.enabled?'danger':'primary';mode.textContent=v.modeLabel;mode.dataset.act=v.mode;
    mode.disabled=!v.enabled&&!!active;
    el('alert').hidden=!active;
    el('alert').innerHTML=active?safe(v.issue)+(active.stage==='reserved'?'':'<button data-act="checked">模拟现场核实</button>'):'';
    el('stats').innerHTML=v.stats.map(s=>'<button data-tab="'+s.key+'" data-filter="'+s.filter+'">'+
      s.label+'<b>'+s.value+'</b></button>').join('');
    const left=el('tabs').scrollLeft;
    el('tabs').innerHTML=v.tabs.map(t=>'<button data-tab="'+t.key+'" class="'+(q.tab===t.key?'selected':'')+'">'+
      t.label+(t.key==='notices'&&v.totals.undelivered?'<i>'+v.totals.undelivered+'</i>':'')+'</button>').join('');
    el('tabs').scrollLeft=left;
    el('tools').hidden=el('count').parentElement.hidden=q.tab==='usage';
    el('find').value=q.search;el('date').hidden=!['log','notices'].includes(q.tab);el('date').value=q.date;
    el('filter').hidden=!v.filters.length;el('filter').innerHTML=options(v.filters);el('filter').value=q.filter;
    el('list').innerHTML=q.tab==='usage'?usage(v.usage):v.rows.map(row).join('')||
      '<p class="empty">'+(q.tab==='waiting'&&!q.search?'暂无待审批申请':'没有符合条件的记录')+'</p>';
    el('count').textContent='共 '+v.count+' 条 · '+v.page+' / '+v.pages;
    el('back').disabled=v.page===1;el('next').disabled=v.page===v.pages;
    el('apply').disabled=!v.enabled;
    el('arrive').disabled=true;
    tick();say(message);
    const choices=await demo.choices();
    if(v!==ui.current())return;
    el('guest').innerHTML=options(choices);
    if(choices.some(i=>i.key===selected))el('guest').value=selected;
    el('arrive').disabled=!v.enabled||!!active||!choices.length;
  }
  function find(){
    const search=el('find').value.trim();
    if(!/^[0-9]{0,8}$/.test(search))return say('请填写最多 8 位数字编号');
    return ui.refresh({search,filter:el('filter').value||'all',date:el('date').value});
  }
  el('find').onkeydown=e=>{if(e.key==='Enter')find()};
  el('filter').onchange=el('date').onchange=find;
  el('guest').onchange=e=>{selected=e.target.value};
  document.addEventListener('click',async e=>{
    const button=e.target.closest('button');
    if(!button||button.disabled)return;
    const {act,index,cmd,tab,filter}=button.dataset;
    const v=ui.current();
    if(cmd==='refresh')return ui.refresh({page:v?.page||1});
    if(!v)return;
    if(act){
      if(act==='approve')selected=v.rows[index].id;
      return ui.act(act,Number(index));
    }
    if(tab)return ui.refresh({tab,filter:filter||'all'});
    if(cmd==='clear')return ui.refresh({tab:v.query.tab});
    if(cmd==='find')return find();
    if(cmd==='back'||cmd==='next')return ui.refresh({page:v.page+(cmd==='next'?1:-1)});
    if(cmd==='apply'){
      button.disabled=true;
      const r=await demo.apply();
      return ui.refresh({tab:'waiting',page:Math.ceil((v.totals.waiting+1)/8)},
        r.stage==='waiting'?guestOps.number(r.id)+' 已申请':'申请未提交');
    }
    if(cmd==='arrive'){
      button.disabled=true;
      const r=await demo.arrive(el('guest').value,el('outcome').value);
      const message={limited:'操作过于频繁，请稍后再试',uncertain:'回执超时，已停止后续开门',
        failed:'模拟失败，未重试',acknowledged:'模拟解锁成功，请核实现场',denied:'现场证明不足，已拒绝'};
      await ui.refresh({tab:'log',filter:'door'},message[r.stage]||'本次未执行，请查看状态');
      el('hero').scrollIntoView();
    }
  });
  await ui.refresh();
  setInterval(tick,1000);
})().catch(()=>{document.getElementById('state').textContent='演练初始化失败，请检查本地文件。'});
