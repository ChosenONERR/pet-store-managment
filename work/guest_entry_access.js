'use strict';
// Separate from all pilot and device protocols. This service manages permissions only.
const {createHash,createHmac,randomUUID}=require('node:crypto');
const {guestNotice}=require('./guest_entry_notice');
const {store,PAGE}=require('./guest_entry_access_store');
const modeKey='access_control';
const ttl=300000;
const positive=n=>Number.isSafeInteger(n)&&n>0;
const version=n=>positive(n)||n===0;
const time=t=>positive(t)&&t<4000000000000;
const hex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const guestId=id=>typeof id==='string'&&/^g[1-9][0-9]{0,7}$/.test(id);
const day=t=>new Date(t+28800000).toISOString().slice(0,10);
const result=stage=>({stage});
const unavailable=()=>result('unavailable');
const fields={
  enter:[],request:['version','modeVersion'],cancel:['ticket'],
  state:[],list:['tab','filter','id','date','before'],pause:[],resume:['version'],
  approve:['id','version'],refuse:['id','version'],block:['id','version'],
  revoke:['id','version'],unblock:['id','version']
};
const guestActions=['enter','request','cancel'];
const transitions={
  request:[['new'],'waiting'],cancel:[['waiting'],'new'],approve:[['waiting'],'granted'],
  refuse:[['waiting'],'new'],revoke:[['granted'],'new'],block:[['granted','waiting','new'],'blocked'],
  unblock:[['blocked'],'new']
};
const notices=['request','pause','resume','block','revoke'];
const isNotice=kind=>notices.includes(kind);
const activeStates=['waiting','granted','new','blocked'];

function requireValid(value){if(!value)throw Error()}
function binding(config){
  requireValid(config&&hex(config.owner)&&hex(config.secret)&&
    [config.appid,config.env].every(s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,96}$/.test(s)));
  const digest=parts=>createHmac('sha256',Buffer.from(config.secret,'hex'))
    .update(JSON.stringify(['access-v1',config.appid,config.env,...parts])).digest('hex');
  const preview=config.preview===true;
  if(preview)requireValid(typeof config.batch==='string'&&/^[a-f0-9]{32}$/.test(config.batch)&&
    hex(config.tester)&&createHash('sha256').update(config.batch+config.owner).digest('hex')!==config.tester);
  const scope=preview?['approval-preview',config.owner,config.batch,config.tester]:['control',config.owner];
  return {scope:digest(scope),subject:openid=>digest([preview?'preview-member':'member',openid])};
}
// Returns data only. No initialization action is exposed to any client.
function initialRow(config){
  return {_id:modeKey,type:'control',scope:binding(config).scope,enabled:false,
    version:0,modeVersion:0,serial:0,last:0};
}
function actor(cloud,config,context,keys){
  let raw=context?.environment;
  if(typeof raw==='string')raw=JSON.parse(raw);
  const {APPID,OPENID,ENV,FROM_APPID}=cloud.getWXContext();
  requireValid(APPID===config.appid&&ENV===config.env&&(!FROM_APPID||FROM_APPID===APPID)&&
    typeof OPENID==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(OPENID)&&
    raw?.WX_APPID===APPID&&raw.WX_OPENID===OPENID);
  const who=createHash('sha256').update([APPID,ENV,OPENID].join(':')).digest('hex');
  const owner=who===config.owner;
  if(!owner&&config.preview===true&&createHash('sha256').update(config.batch+who).digest('hex')!==config.tester)return null;
  return owner?{owner:true}:{owner:false,subject:keys.subject(OPENID)};
}
function parse(input,who,env){
  requireValid(input&&typeof input==='object'&&!Array.isArray(input)&&Object.hasOwn(input,'action')&&
    Object.hasOwn(input,'accessVersion')&&input.accessVersion===1&&
    typeof input.action==='string'&&Object.hasOwn(fields,input.action)&&
    (input.envName===undefined||input.envName===env));
  const action=input.action,allowed=fields[action];
  requireValid(action==='enter'||who.owner!==guestActions.includes(action));
  // As in guest_guard, project known action fields only. Never merge platform data into x.
  const reserved=/^(_action|owner|open_?id|role|grant|time|now|user_?id|appid|caller|subject|actor|__proto__|constructor|prototype|limit|offset|observed|request|scope|(tap|self|pilot|guard|trial|mode)?version)$/i;
  const business=Object.values(fields).flat();
  requireValid(Object.keys(input).every(k=>k==='accessVersion'||allowed.includes(k)||
    (!reserved.test(k)&&!business.includes(k))));
  const x={action};
  for(const key of allowed)if(Object.hasOwn(input,key))x[key]=input[key];
  if(action==='list'){
    requireValid(['waiting','members','log','notices'].includes(x.tab));
    if(x.before!==undefined)requireValid(positive(x.before));
    if(x.id!==undefined)requireValid(guestId(x.id));
    if(x.filter!==undefined)requireValid(x.tab==='members'&&['granted','blocked','waiting'].includes(x.filter));
    if(x.date!==undefined)requireValid(['log','notices'].includes(x.tab)&&typeof x.date==='string'&&
      /^\d{4}-\d{2}-\d{2}$/.test(x.date)&&new Date(x.date).toISOString().slice(0,10)===x.date);
  }else for(const k of allowed){
    requireValid(k==='id'?guestId(x[k]):k==='ticket'?positive(x[k]):version(x[k]));
  }
  return x;
}
async function control(repo,scope,now){
  const row=await repo.get(modeKey);
  requireValid(row?.type==='control'&&row.scope===scope&&typeof row.enabled==='boolean'&&
    version(row.version)&&row.version<Number.MAX_SAFE_INTEGER&&version(row.modeVersion)&&
    row.modeVersion<=row.version&&version(row.serial)&&row.serial<=99999999&&row.serial<=row.version&&
    time(now)&&version(row.last)&&row.last<=now&&(!row.enabled||row.modeVersion>0));
  return row;
}
function checkMember(p,c){
  requireValid(p?.type==='member'&&p.scope===c.scope&&hex(p._id)&&guestId(p.id)&&
    Number(p.id.slice(1))<=c.serial&&positive(p.version)&&p.version<=c.version&&
    positive(p.epoch)&&p.epoch<=c.modeVersion&&time(p.at)&&p.at<=c.last&&
    activeStates.includes(p.state)&&p.until===(p.state==='waiting'?p.at+ttl:0));
  return p;
}
function effective(p,c,now){
  if(!p)return 'new';
  if(p.state==='waiting'&&(!c.enabled||p.epoch!==c.modeVersion||now>=p.until))return 'new';
  return p.state;
}
function guestView(p,c,now){
  if(!c.enabled)return result('paused');
  const stage=effective(p,c,now);
  if(stage==='blocked')return result(stage);
  return {stage,version:p?.version||0,modeVersion:c.modeVersion,...(p?{id:p.id}:{}),
    ...(stage==='waiting'?{ticket:p.version,remaining:p.until-now}:{})};
}
function settings(c){return {stage:'state',enabled:c.enabled,version:c.modeVersion}}
function audit(c,kind,id){
  return {type:'event',scope:c.scope,id,version:c.version,kind,at:c.last,day:day(c.last),
    notice:isNotice(kind)?'pending':'none',notify:isNotice(kind)};
}
function checkEvent(e,c){
  requireValid(e?.scope===c.scope&&e.type==='event'&&positive(e.version)&&e.version<=c.version&&
    e._id==='e'+e.version&&time(e.at)&&e.at<=c.last&&e.day===day(e.at)&&
    (['pause','resume'].includes(e.kind)?e.id===null:Object.hasOwn(transitions,e.kind)&&guestId(e.id))&&
    e.notify===isNotice(e.kind)&&(e.notify?['pending','sending','sent','failed','unknown','closed'].includes(e.notice):e.notice==='none'));
  return e;
}
async function change(repo,x,who,scope,clock){
  let now=clock();
  const c=await control(repo,scope,now);
  const kind=x.action,mode=kind==='pause'||kind==='resume';
  let p=null,created=false,subject=who.subject,approvalDeadline;
  if(mode){
    if(kind==='pause'&&!c.enabled)return result('paused');
    if(kind==='resume'&&(c.enabled||x.version!==c.modeVersion))return result('stale');
    c.enabled=kind==='resume';c.modeVersion=c.version+1;
  }else{
    if(!c.enabled&&(!who.owner||kind==='approve'))return result('paused');
    if(who.owner){
      const link=await repo.get(x.id);
      if(!link)return result('stale');
      requireValid(link.type==='link'&&link.scope===scope&&hex(link.subject));
      subject=link.subject;
    }
    p=await repo.get(subject);
    if(p)checkMember(p,c);
    if(who.owner)requireValid(p?.id===x.id);
    const current=clock();
    requireValid(time(current)&&current>=now);
    now=current;
    const state=effective(p,c,now);
    if(kind==='request'){
      if(state!=='new')return guestView(p,c,now);
      if(x.modeVersion!==c.modeVersion||x.version!==(p?.version||0))return result('stale');
      if(!p){
        requireValid(c.serial<99999999);
        created=true;
        p={type:'member',scope,id:'g'+(++c.serial)};
      }
    }else if(!p||p.version!==(kind==='cancel'?x.ticket:x.version))return result('stale');
    const [from,to]=transitions[kind];
    if(!from.includes(state))return result('stale');
    if(kind==='approve')approvalDeadline=p.until;
    Object.assign(p,{state:to,at:now,epoch:c.modeVersion,version:c.version+1,until:to==='waiting'?now+ttl:0});
  }
  c.version++;c.last=now;
  const e=audit(c,kind,p?.id||null);
  // Every state change writes the same control document. A concurrent pause must conflict.
  await repo.replace(modeKey,c);
  if(created){
    await repo.insert(p.id,{type:'link',scope,subject});
    await repo.insert(subject,p);
  }else if(p)await repo.replace(subject,p);
  await repo.insert('e'+e.version,e);
  if(kind==='approve'){
    const final=clock();
    requireValid(time(final)&&final>=now&&final<approvalDeadline);
  }
  const reply=mode?result(c.enabled?'enabled':'paused'):who.owner?result('saved'):
    kind==='cancel'?result('cancelled'):guestView(p,c,now);
  return {reply,notifyVersion:e.notify?e.version:null};
}

async function list(repo,x,c,now){
  const people=['members','waiting'].includes(x.tab);
  const where={scope:c.scope,type:people?'member':'event'};
  if(x.id)where.id=x.id;
  if(x.date)where.day=x.date;
  if(x.tab==='notices')where.notify=true;
  if(x.filter)where.state=x.filter;
  if(x.tab==='waiting')where.state='waiting';
  const waiting=where.state==='waiting';
  if(waiting)where.epoch=c.modeVersion;
  const items=waiting&&!c.enabled?[]:await repo.page(where,x.before,waiting?now:null);
  let prev=x.before||Infinity;
  const rows=items.map(item=>{
    requireValid(item.version<prev&&Object.entries(where).every(([k,v])=>item[k]===v));
    prev=item.version;
    if(people){
      const p=checkMember(item,c),state=effective(p,c,now);
      requireValid(!waiting||state==='waiting');
      return {id:p.id,version:p.version,state,at:p.at,until:state==='waiting'?p.until:0};
    }
    const {id,kind,at,version}=checkEvent(item,c);
    let notice=item.notice;
    if(notice==='sending'&&now-item.claimed>=15000)notice='unknown';
    if(['pending','failed'].includes(notice)&&(
      kind==='request'&&(now-at>=ttl||version<c.modeVersion)||
      ['pause','resume'].includes(kind)&&version!==c.modeVersion))notice='closed';
    return {id,kind,at,version,notice};
  });
  return {stage:'list',rows:rows.slice(0,PAGE),before:rows.length>PAGE?rows[PAGE-1].version:null,
    enabled:c.enabled,modeVersion:c.modeVersion};
}
// A caller cannot provide a recipient, free text or a receipt. Claim before doing any I/O.
async function deliver({repo,scope,clock,notifyOwner,version,manual=false}){
  const key='e'+version,token=randomUUID();
  try{
    const claim=await repo.atomic(async tx=>{
      const now=clock(),c=await control(tx,scope,now);
      const e=checkEvent(await tx.get(key),c);
      if(e.notice!=='pending'&&!(manual&&e.notice==='failed'))return null;
      let valid=true;
      if(e.kind==='request'){
        const link=await tx.get(e.id);
        requireValid(link?.scope===scope&&link.type==='link'&&hex(link.subject));
        const p=checkMember(await tx.get(link.subject),c);
        valid=p.id===e.id&&p.version===e.version&&effective(p,c,now)==='waiting';
      }
      if(e.kind==='resume'||e.kind==='pause')valid=c.modeVersion===e.version;
      e.notice=valid?'sending':'closed';
      if(valid){e.claimed=now;e.token=token}
      await tx.replace(key,e);
      return valid?{kind:e.kind,id:e.id,time:e.at,revision:e.version}:null;
    });
    if(!claim)return 'inactive';
    let status='unknown',timer;
    try{
      const send=Promise.resolve().then(()=>notifyOwner(guestNotice(claim),
        Object.freeze({...claim,scope,source:'access'})));
      const receipt=await Promise.race([send,new Promise(resolve=>{timer=setTimeout(resolve,3000)})]);
      if(receipt==='sent'||receipt==='failed')status=receipt;
    }catch{/* no retry after an ambiguous result */}finally{clearTimeout(timer)}
    return await repo.atomic(async tx=>{
      const now=clock(),c=await control(tx,scope,now),e=checkEvent(await tx.get(key),c);
      requireValid(e.notice==='sending'&&e.token===token&&now>=e.claimed);
      e.notice=now-e.claimed<15000?status:'unknown';
      await tx.replace(key,e);
      return e.notice;
    });
  }catch{return 'unknown'}
}
// Host-only recovery of a known event. Never exported by the cloud function entry.
async function deliverNotice({cloud,config,clock=Date.now,notifyOwner,version,manual}){
  if(config?.preview===true||!positive(version)||typeof notifyOwner!=='function')return 'inactive';
  try{
    const {scope}=binding(config),repo=store(cloud.database({throwOnNotFound:false}));
    return await deliver({repo,scope,clock,notifyOwner,version,manual:manual===true});
  }catch{return 'unknown'}
}
function service({cloud,config,clock=Date.now,notifyOwner}){
  return async(input,context)=>{
    const respond=r=>({accessVersion:1,...r});
    let who,keys,x,reason='CONFIG';
    try{
      keys=binding(config);reason='CONTEXT';
      who=actor(cloud,config,context,keys);
      if(!who)return respond({stage:'denied',code:'ACCOUNT'});
      reason='INPUT';
      x=parse(input,who,config.env);
    }catch{return respond({stage:'denied',code:reason})}
    try{
      const repo=store(cloud.database({throwOnNotFound:false}));
      if(['state','enter','list'].includes(x.action)){
        const now=clock(),c=await control(repo,keys.scope,now);
        if(x.action==='state')return respond(settings(c));
        if(who.owner&&x.action==='enter')return respond({...settings(c),stage:'owner'});
        if(x.action==='list')return respond(await list(repo,x,c,now));
        if(!c.enabled)return respond(result('paused'));
        const p=await repo.get(who.subject);
        const readAt=clock();
        requireValid(time(readAt)&&readAt>=now);
        return respond(guestView(p?checkMember(p,c):null,c,readAt));
      }
      const changed=await repo.atomic(tx=>change(tx,x,who,keys.scope,clock));
      if(!changed.reply)return respond(changed);
      if(config.preview!==true&&changed.notifyVersion&&notifyOwner){
        const status=await deliver({repo,scope:keys.scope,clock,notifyOwner,version:changed.notifyVersion});
        if(who.owner)changed.reply.notice=status;
      }
      return respond(changed.reply);
    }catch{return respond(unavailable())}
  };
}
// Host only. Resolve the platform identity before the first await, never from event data.
function accessPrincipal(cloud,config,context){
  requireValid(config?.preview===false);
  const keys=binding(config);
  return Object.freeze({...actor(cloud,config,context,keys),scope:keys.scope});
}
function previewPrincipal(cloud,config,context){
  requireValid(config?.preview===true);
  const keys=binding(config),who=actor(cloud,config,context,keys);
  requireValid(who);
  return Object.freeze({...who,scope:keys.scope});
}
async function currentGrant(tx,principal,id,now){
  const c=await control(tx,principal.scope,now);
  requireValid(c.enabled&&guestId(id));
  const link=await tx.get(id);
  requireValid(link?.type==='link'&&link.scope===c.scope&&hex(link.subject)&&
    (principal.owner===true||principal.subject===link.subject));
  const p=checkMember(await tx.get(link.subject),c);
  requireValid(p.id===id&&p.state==='granted');
  return {control:c,version:p.version};
}
module.exports={service,initialRow,deliverNotice,accessPrincipal,previewPrincipal,currentGrant};
