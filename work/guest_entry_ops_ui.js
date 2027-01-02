'use strict';
const guestOpsUI=(()=>{
  const tabs={waiting:'待审批',members:'顾客权限',log:'进店记录',notices:'飞书预览',usage:'资源用量'};
  const status={pending:'待模拟',sending:'等待回执',sent:'模拟送达',failed:'模拟失败',unknown:'送达不明',closed:'申请已结束'};
  const filters={members:{waiting:'待审批',granted:'已授权',blocked:'黑名单',new:'未授权'},
    log:{door:'开门',access:'权限与管理',alarm:'异常'},notices:status};
  const labels={approve:'通过',refuse:'拒绝',block:'拉黑',unblock:'解除拉黑',revoke:'撤权',
    resume:'恢复进店',pause:'紧急停用',checked:'模拟现场核实',deliver:'模拟送达',retry:'模拟补发'};
  const actions={waiting:['refuse','approve'],granted:['block','revoke'],new:['block'],blocked:['unblock']};
  const pairs=o=>Object.keys(o).map(key=>({key,label:o[key]}));
  function view(board,query){
    const {tab}=query;
    const rows=board.rows.map(r=>{
      const choices=r.state?actions[r.state]:r.notice==='pending'?['deliver']:r.notice==='failed'?['retry']:[];
      const tone=r.state==='blocked'||r.alert||['failed','unknown'].includes(r.notice)?'red':
        r.state==='waiting'||r.notice==='pending'?'gold':'green';
      return {...r,tone,badge:status[r.notice]||r.label,choices:choices.map(key=>({key,label:labels[key]}))};
    });
    const active=board.active;
    const issue=active?active.name+' · '+({reserved:'等待回执，请稍后刷新',
      acknowledged:'模拟解锁成功，待核实关门和回锁',uncertain:'结果不明，请勿再次开门'})[active.stage]:'';
    const stats=[['待审批','waiting','waiting'],['已授权','granted','members'],['今日成功','success','log'],
      ['今日异常','issues','log']].map(([label,k,key])=>({label,key,value:board.totals[k],
        filter:k==='issues'?'alarm':k==='granted'?'granted':'all'}));
    return {...board,rows,issue,stats,query,title:tabs[tab],tabs:pairs(tabs),
      filters:filters[tab]?pairs({all:'全部',...filters[tab]}):[],pages:Math.max(1,Math.ceil(board.count/8)),
      mode:board.enabled?'pause':'resume',modeLabel:board.enabled?labels.pause:labels.resume};
  }
  function command(v,key,index){
    const row=v.rows[index];
    if(key===v.mode)return {action:key,version:v.version};
    if(key==='checked'&&v.active&&v.active.stage!=='reserved')
      return {action:key,attempt:v.active.attempt,closed:true,locked:true};
    if(!row?.choices.some(c=>c.key===key))return null;
    if(row.notice)return {action:key,key:row.key};
    return {action:key,id:row.id,version:row.version};
  }
  function question(v,key,index){
    const person=v.rows[index]?.name||'';
    return {approve:'已核对 '+person+' 的身份？通过后可反复申请模拟开门，本次不会开门。',
      refuse:'拒绝 '+person+' 本次申请？对方可重新申请。',
      block:'拉黑 '+person+' 并终止其检测？解除前无法再次申请。',
      unblock:'解除 '+person+' 的黑名单限制？对方需重新申请。',
      revoke:'撤销 '+person+' 的权限并终止其检测？',
      resume:'恢复模拟进店？原有授权保留，未完成的申请需要重新提交。',
      pause:'立即停止新申请和检测？待审批会清空，已占用的请求仍需核实。',
      checked:'仅作演练。模拟店主已到现场，确认门已关严、已回锁，且没有待执行的指令？',
      deliver:'模拟通知已送达店主？全程不发送消息。',retry:'仅模拟补发这条此前明确失败的通知？不会再次开门。'}[key];
  }
  const initial=tab=>({tab,filter:'all',page:1,search:'',date:''});
  function controller({owner,confirm,render,deliver}){
    let last=null,query=initial('waiting'),generation=0,busy=false;
    async function refresh(changes={},message=''){
      const gen=++generation;
      if(changes.tab)query=initial(changes.tab);
      query={...query,page:1,...changes};
      const requested={...query};
      last=null;
      try{
        const result=await owner({action:'board',...requested});
        if(gen!==generation)return;
        if(result.stage!=='board')throw Error();
        query.page=result.page;
        last=view(result,{...query});
        render(last,message);
      }catch{
        if(gen===generation)render(null,'无法读取状态，请刷新核对。');
      }
    }
    async function act(key,index){
      if(busy||!last)return;
      const v=last,x=command(v,key,index);
      if(!x)return;
      busy=true;
      const gen=generation;
      try{
        if(!await confirm(question(v,key,index))||gen!==generation)return;
        const r=await (['deliver','retry'].includes(x.action)?deliver(x):owner(x));
        if(gen!==generation)return;
        const message=['saved','checked','enabled','paused','sent'].includes(r.stage)?
          labels[key]+'已完成':r.stage==='stale'||r.stage==='inactive'?'状态已变化，请重新核对':'操作结果未确认，请查看记录。';
        await refresh({page:query.page},message);
      }catch{
        if(gen===generation)await refresh({page:query.page},'操作结果未确认，请查看记录。');
      }finally{busy=false}
    }
    return {refresh,act,current:()=>last,hide(){generation++;last=null}};
  }
  return {controller,view};
})();
if(typeof module!=='undefined')module.exports=guestOpsUI;
