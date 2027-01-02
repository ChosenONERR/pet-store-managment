'use strict';
// Offline only. The host supplies an authenticated, anonymous subject separately from the event.
// No lock, WeChat, Feishu, scheduler or network dependency.
const guestOps=(()=>{
  const copy=x=>JSON.parse(JSON.stringify(x));
  const day=t=>new Date(t+28800000).toISOString().slice(0,10);
  const stamp=t=>new Date(t+28800000).toISOString().slice(0,19).replace('T',' ');
  const number=id=>'访客 '+id.slice(1).padStart(4,'0');
  const validId=id=>typeof id==='string'&&/^g[1-9][0-9]{0,7}$/.test(id);
  const validTime=t=>Number.isSafeInteger(t)&&t>0&&t<4000000000000;
  const labels={
    request:'申请进店权限',approve:'已授权',refuse:'已拒绝',cancel:'已撤回',expired:'申请已过期',
    revoke:'已撤销权限',block:'已加入黑名单',unblock:'已解除拉黑，需重新申请',
    pause:'已紧急停用',resume:'已恢复进店',limited:'触发频率限制',weak:'到店检测未通过',
    timeout:'到店检测超时',denied:'现场核验未通过',reserved:'等待模拟回执',
    acknowledged:'模拟解锁成功',failed:'模拟开锁失败',uncertain:'开锁结果待核实',
    stopped:'请求已中止',checked:'店主已核查现场',alert:'操作量达到提醒值'
  };
  const alarm=['limited','denied','failed','uncertain','alert'];
  const door=['reserved','acknowledged','failed','uncertain','stopped','denied','weak','timeout','limited','checked'];
  const notified=['request','pause','resume','acknowledged','failed','uncertain','denied','limited','alert','stopped'];
  const states={waiting:'待审批',granted:'已授权',blocked:'黑名单',new:'未授权'};
  const blank=()=>({format:'offline-ops-1',rev:0,last:0,enabled:false,modeRev:0,people:{},
    recent:[],active:null,events:[],sequence:0,alertDay:''});
  function memory(seed=blank()){
    let row=copy(seed);
    return {
      async read(){return copy(row)},
      async commit(rev,next){
        if(row.rev!==rev||next.rev!==rev+1)return false;
        row=copy(next);return true;
      }
    };
  }
  function validate(s){
    const int=x=>Number.isSafeInteger(x)&&x>=0;
    if(s?.format!=='offline-ops-1'||!int(s.rev)||!int(s.modeRev)||!int(s.sequence)||
      !int(s.last)||typeof s.enabled!=='boolean'||s.people?.constructor!==Object||
      !Array.isArray(s.events)||!Array.isArray(s.recent)||s.events.length!==s.sequence)throw Error();
    const expected={request:'waiting',approve:'granted',block:'blocked',refuse:'new',cancel:'new',
      expired:'new',revoke:'new',unblock:'new'};
    const latest=new Map(),recent=[];
    let mode;
    for(const e of s.events){
      if(Object.hasOwn(expected,e.kind))latest.set(e.id,e.key);
      if(e.kind==='resume'||e.kind==='pause')mode=e;
      if(e.kind==='reserved'&&e.at>s.last-300000)recent.push({id:e.id,at:e.at});
    }
    if(s.modeRev!==(mode?.key||0)||s.enabled!==(mode?.kind==='resume')||
      latest.size!==Object.keys(s.people).length)throw Error();
    for(const [id,p] of Object.entries(s.people)){
      const event=s.events[p.version-1];
      if(!validId(id)||p.id!==id||!Object.hasOwn(states,p.state)||!int(p.version)||p.version>s.sequence||
        event?.id!==id||latest.get(id)!==p.version||event.at!==p.changed||expected[event.kind]!==p.state||
        !validTime(p.changed)||p.changed>s.last||(p.state==='waiting'&&p.until!==p.changed+300000)||
        (p.scan&&(!s.enabled||p.state!=='granted'||!int(p.scan.key)||!p.scan.key||p.scan.key>s.rev||
          p.scan.at<p.changed||p.scan.at>s.last||!validTime(p.scan.at))))throw Error();
    }
    for(const [i,e] of s.events.entries()){
      if(e.key!==i+1||!Object.hasOwn(labels,e.kind)||!validTime(e.at)||e.at>s.last||
        (e.id!==null&&!s.people[e.id])||(i&&e.at<s.events[i-1].at)||
        !['none','pending','sending','sent','failed','unknown','closed'].includes(e.notice))throw Error();
    }
    for(const [i,r] of s.recent.entries())if(!s.people[r.id]||!validTime(r.at)||r.at>s.last||
      (i&&r.at<s.recent[i-1].at))throw Error();
    const recorded=s.recent.filter(r=>r.at>s.last-300000);
    if(recorded.length!==recent.length||recorded.some((r,i)=>r.id!==recent[i].id||r.at!==recent[i].at))throw Error();
    const a=s.active;
    const last=s.events.findLast(e=>['reserved','failed','checked','acknowledged','uncertain'].includes(e.kind));
    const pending=last&&['reserved','acknowledged','uncertain'].includes(last.kind);
    if(Boolean(a)!==Boolean(pending)||a&&(a.stage!==last.kind||a.id!==last.id||
      a.key!==(last.attempt||last.key)||a.key!==s.events.findLast(e=>e.kind==='reserved')?.key))throw Error();
    if(a&&(!validId(a.id)||!s.people[a.id]||!['reserved','uncertain','acknowledged'].includes(a.stage)||
      !validTime(a.at)||a.at>s.last||s.events[a.key-1]?.kind!=='reserved'||
      s.events[a.key-1].id!==a.id||s.events[a.key-1].at!==a.at))throw Error();
  }
  function emit(s,at,kind,id=null,attempt=null){
    const key=++s.sequence;
    const notice=notified.includes(kind)?'pending':'none';
    s.events.push({key,kind,id,at,attempt,notice});
    return key;
  }
  function change(s,p,now,state,kind){
    const original=s.events[p.version-1];
    if(original?.kind==='request'&&['pending','failed'].includes(original.notice))original.notice='closed';
    p.state=state;p.changed=now;p.until=state==='waiting'?now+300000:0;
    p.scan=null;p.version=emit(s,now,kind,p.id);
  }
  function settle(s,now){
    for(const p of Object.values(s.people)){
      if(p.state==='waiting'&&now>=p.until)change(s,p,now,'new','expired');
      if(p.scan&&now-p.scan.at>=15000){p.scan=null;emit(s,now,'timeout',p.id)}
    }
    const a=s.active;
    if(a?.stage==='reserved'&&now-a.at>=5000){
      a.stage='uncertain';emit(s,now,'uncertain',a.id,a.key);
    }
    for(const e of s.events)if(e.notice==='sending'&&now-e.claimed>=15000)e.notice='unknown';
  }
  function limit(s,id,now){
    const recent=s.recent.filter(e=>e.at>now-300000&&e.id===id);
    const last=s.recent.at(-1);
    return Math.max(0,(last?last.at+5000:0)-now,(recent.length>=6?recent.at(-6).at+300000:0)-now);
  }
  function result(s,id,now){
    const p=s.people[id],a=s.active;
    if(a?.id===id)return {stage:a.stage,attempt:a.key};
    if(!s.enabled)return {stage:'paused'};
    if(p?.state==='blocked')return {stage:'blocked'};
    if(p?.state==='waiting')return {stage:'waiting',id,ticket:p.version,remaining:p.until-now};
    if(p?.state!=='granted')return {stage:'new',id};
    if(a)return {stage:'busy'};
    const remaining=limit(s,id,now);
    return remaining?{stage:'limited',remaining}:{stage:'granted',id};
  }
  function visitor(s,id,x,now){
    let p=s.people[id];
    if(x.action==='enter')return result(s,id,now);
    if(x.action==='receipt'){
      const event=s.events.findLast(e=>e.id===id&&e.attempt===x.attempt&&['acknowledged','failed','uncertain'].includes(e.kind));
      return event?{stage:event.kind}:s.active?.id===id&&s.active.key===x.attempt?{stage:s.active.stage}:{stage:'unknown'};
    }
    if(!s.enabled)return {stage:'paused'};
    if(p?.state==='blocked')return {stage:'blocked'};
    if(x.action==='request'){
      if(!p)p=s.people[id]={id};
      if(!p.state||p.state==='new')change(s,p,now,'waiting','request');
      return result(s,id,now);
    }
    if(x.action==='cancel'&&p?.state==='waiting'&&x.ticket===p.version){
      change(s,p,now,'new','cancel');return {stage:'cancelled'};
    }
    if(p?.state!=='granted')return {stage:'denied'};
    if(x.action==='begin'){
      const status=result(s,id,now);
      if(status.stage!=='granted'){
        if(status.stage==='limited'&&status.remaining>5000&&now>=(p.warnUntil||0)){
          p.warnUntil=now+status.remaining;emit(s,now,'limited',id);
        }
        return status;
      }
      if(p.scan)return {stage:'busy'};
      p.scan={key:s.rev+1,at:now};
      return {stage:'scan',key:p.scan.key};
    }
    if(x.action==='leave'&&p.scan&&p.scan.key===x.key){p.scan=null;return {stage:'cancelled'}}
    return {stage:'denied'};
  }
  // The visitor cannot submit evidence, resolve a receipt, or act on another account.
  function device(s,x,now){
    const p=s.people[x.id],a=s.active;
    if(x.action==='reserve'){
      if(!s.enabled||p?.state!=='granted'||!p.scan||p.scan.key!==x.key)return {stage:'expired'};
      const elapsed=now-p.scan.at;p.scan=null;
      if(elapsed<3000||elapsed>=15000||x.ble!==true){emit(s,now,'weak',p.id);return {stage:'weak'}}
      if(x.presence!==true||x.locked!==true||x.closed!==true||x.online!==true||
        !validTime(x.checkedAt)||x.checkedAt<=now-elapsed||now<x.checkedAt||now-x.checkedAt>=3000){
        emit(s,now,'denied',p.id);return {stage:'denied'};
      }
      if(a||limit(s,p.id,now))return {stage:'busy'};
      const key=emit(s,now,'reserved',p.id);
      s.active={key,id:p.id,stage:'reserved',at:now};
      s.recent=s.recent.filter(e=>e.at>now-300000);
      s.recent.push({id:p.id,at:now});
      return {stage:'reserved',attempt:key};
    }
    if(x.action!=='resolve'||!a||a.stage!=='reserved'||x.attempt!==a.key||x.id!==a.id)return {stage:'inactive'};
    const stage=['acknowledged','failed'].includes(x.outcome)?x.outcome:'uncertain';
    emit(s,now,stage,a.id,a.key);
    if(stage==='failed')s.active=null;
    else a.stage=stage;
    return {stage};
  }
  function interrupt(s,id,now){
    const a=s.active;
    if(a?.stage==='reserved'&&(!id||a.id===id)){
      a.stage='uncertain';emit(s,now,'uncertain',a.id,a.key);
    }
  }
  function manage(s,x,now){
    if(x.action==='pause'){
      if(!s.enabled)return {stage:'paused'};
      s.enabled=false;s.modeRev=emit(s,now,'pause');
      for(const p of Object.values(s.people)){
        if(p.scan){p.scan=null;emit(s,now,'stopped',p.id)}
        if(p.state==='waiting')change(s,p,now,'new','cancel');
      }
      interrupt(s,null,now);return {stage:'paused'};
    }
    if(x.action==='resume'){
      if(s.enabled||x.version!==s.modeRev||s.active)return {stage:'stale'};
      s.enabled=true;s.modeRev=emit(s,now,'resume');return {stage:'enabled'};
    }
    if(x.action==='checked'){
      const a=s.active;
      if(!a||a.stage==='reserved'||x.attempt!==a.key||x.closed!==true||x.locked!==true)return {stage:'stale'};
      emit(s,now,'checked',a.id,a.key);s.active=null;
      return {stage:'checked'};
    }
    const p=validId(x.id)&&s.people[x.id];
    if(!p||x.version!==p.version)return {stage:'stale'};
    const transitions={approve:['waiting','granted'],refuse:['waiting','new'],
      revoke:['granted','new'],unblock:['blocked','new']};
    if(x.action==='block'&&p.state!=='blocked'){
      interrupt(s,p.id,now);change(s,p,now,'blocked','block');return {stage:'saved'};
    }
    if(!Object.hasOwn(transitions,x.action))return {stage:'denied'};
    const [from,to]=transitions[x.action];
    if(p.state!==from||from==='waiting'&&!s.enabled)return {stage:'stale'};
    if(x.action==='revoke')interrupt(s,p.id,now);
    change(s,p,now,to,x.action);return {stage:'saved'};
  }
  function preview(e){
    const hint={request:'请核对访客编号，申请 5 分钟内有效。',uncertain:'请立即查看门锁，勿重复操作。',
      acknowledged:'请核实人员进出、关门及回锁。',failed:'请检查设备，本次不重试。',denied:'请核实到店情况。',
      alert:'请查看请求量和写入次数。'}[e.kind]||'请在店主管理页查看。';
    return '【离线预览】宠速星 · '+labels[e.kind]+'\n'+(e.id?number(e.id)+' · ':'')+
      stamp(e.at)+'\n'+hint+' 事件 #'+e.key;
  }
  function notify(s,x,now){
    const e=s.events.find(item=>item.key===x.key);
    if(!e||e.notice==='none')return {stage:'inactive'};
    if(x.action==='claim'&&(e.notice==='pending'||(e.notice==='failed'&&x.manual===true))){
      if(e.kind==='request'&&s.people[e.id].version!==e.key)return {stage:'inactive'};
      e.notice='sending';e.claimed=now;e.delivery=s.rev+1;
      return {stage:'sending',key:e.key,delivery:e.delivery,text:preview(e)};
    }
    if(x.action==='ack'&&e.notice==='sending'&&e.delivery===x.delivery){
      e.notice=['sent','failed'].includes(x.status)?x.status:'unknown';
      return {stage:e.notice};
    }
    return {stage:'inactive'};
  }
  function board(s,x,now,usage){
    const tab=x.tab||'waiting',filter=x.filter||'all';
    const q=String(x.search||'').trim();
    if(!/^[0-9]{0,8}$/.test(q)||!['waiting','members','log','notices','usage'].includes(tab)||
      (x.date&&!/^\d{4}-\d{2}-\d{2}$/.test(x.date)))return {stage:'invalid'};
    const matches=id=>!q||(id&&Number(q)===Number(id.slice(1)));
    const people=Object.values(s.people),events=s.events;
    const today=events.filter(e=>day(e.at)===day(now));
    const counts={waiting:0,granted:0,blocked:0,new:0};
    for(const p of people)counts[p.state]++;
    const totals={...counts,success:today.filter(e=>e.kind==='acknowledged').length,
      issues:today.filter(e=>alarm.includes(e.kind)).length,
      undelivered:events.filter(e=>['failed','unknown'].includes(e.notice)).length};
    let rows=[];
    if(tab==='members'||tab==='waiting'){
      rows=people.filter(p=>matches(p.id)&&(tab==='waiting'?p.state==='waiting':filter==='all'||filter===p.state))
        .sort((a,b)=>tab==='waiting'?a.version-b.version:b.version-a.version)
        .map(p=>({id:p.id,key:p.version,name:number(p.id),state:p.state,label:states[p.state],
          time:stamp(p.changed),until:p.until,version:p.version}));
    }else if(tab!=='usage'){
      rows=events.filter(e=>matches(e.id)&&(!x.date||day(e.at)===x.date)&&
        (tab==='notices'?e.notice!=='none'&&(filter==='all'||e.notice===filter):
          filter==='all'||filter==='door'&&door.includes(e.kind)||filter==='alarm'&&alarm.includes(e.kind)||
          filter==='access'&&!door.includes(e.kind))).reverse()
        .map(e=>({key:e.key,id:e.id,name:e.id?number(e.id):'全店',time:stamp(e.at),kind:e.kind,
          label:labels[e.kind],alert:alarm.includes(e.kind),attempt:e.attempt,
          ...(tab==='notices'?{notice:e.notice,preview:preview(e)}:{})}));
    }
    const page=Math.min(Math.max(1,Math.ceil(rows.length/8)),Number.isSafeInteger(x.page)&&x.page>0?x.page:1);
    return {stage:'board',enabled:s.enabled,version:s.modeRev,now,totals,
      active:s.active?{stage:s.active.stage,attempt:s.active.key,name:number(s.active.id)}:null,
      page,count:rows.length,rows:rows.slice((page-1)*8,page*8),usage:{...usage}};
  }
  function create({store,clock=Date.now,alertAt=0}={}){
    let usage={};
    async function handle(role,id,input){
      try{
        const x=copy(input);
        if(!['visitor','owner','device','notifier'].includes(role)||role==='visitor'&&!validId(id)||
          !x||typeof x.action!=='string'||['role','owner','openid','actor','now'].some(k=>k in x)||
          role==='visitor'&&'id' in x)return {stage:'denied'};
        for(let i=0;i<3;i++){
          const s=await store.read(),now=clock();
          validate(s);
          if(!validTime(now)||now<s.last)throw Error();
          if(usage.day!==day(now))usage={day:day(now),reads:0,writes:0,conflicts:0,errors:0,alertAt};
          usage.reads++;
          const before=JSON.stringify(s);
          settle(s,now);
          const isBoard=role==='owner'&&x.action==='board';
          const reply=isBoard?null:role==='owner'?manage(s,x,now):role==='visitor'?visitor(s,id,x,now):
            role==='device'?device(s,x,now):notify(s,x,now);
          if(alertAt>0&&usage.reads>=alertAt&&s.alertDay!==usage.day){
            s.alertDay=usage.day;emit(s,now,'alert');
          }
          if(before!==JSON.stringify(s)){
            const rev=s.rev;s.rev++;s.last=now;validate(s);
            const saved=await store.commit(rev,s);
            if(saved===false){usage.conflicts++;continue}
            if(saved!==true)throw Error();
            usage.writes++;
          }
          return isBoard?board(s,x,now,usage):reply;
        }
      }catch{usage.errors=(usage.errors||0)+1}
      return {stage:'unavailable'};
    }
    // These ports stay with the test host. A page receives only its own bound function.
    return {owner:x=>handle('owner',null,x),guest:id=>x=>handle('visitor',id,x),
      device:x=>handle('device',null,x),notifier:x=>handle('notifier',null,x)};
  }
  return {memory,create,stamp,number,states,labels};
})();
if(typeof module!=='undefined')module.exports=guestOps;
