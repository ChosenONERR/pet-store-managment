// Private event function. Only one new, short-lived test record can authorize delivery.
import {createHash} from 'node:crypto';
import {ownerChannel} from './guest_entry_dispatch_feishu.mjs';
import {store,collection} from './guest_entry_access_store.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const key='notice_smoke_01';
const hex=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);
const valid=n=>Number.isSafeInteger(n)&&n>0&&n<4000000000000;
function check(ok){if(!ok)throw Error()}
export function directService({cloud,config,request,clock=Date.now}){
  check(collection==='guest_dispatch_v1');
  const {appId,openId,appSecret,recipientPin,env}=config;
  check(typeof env==='string'&&/^xingban-pet-[a-z0-9]{17}$/.test(env)&&hex(recipientPin));
  const scope=hash(JSON.stringify([env,key,recipientPin]));
  return async(event,context)=>{
    const denied={status:'inactive'};
    let repo,claim;
    try{
      const wx=cloud.getWXContext();
      if(wx.OPENID||wx.FROM_OPENID||wx.APPID||wx.ENV&&wx.ENV!==env)return denied;
      const raw=context?.environment;
      const info=typeof raw==='string'?JSON.parse(raw):raw;
      if(info?.WX_OPENID||info?.WX_APPID)return denied;
      if(event?.action==='check'&&Object.keys(event).length===1){
        if(typeof appSecret!=='string'||!/^[A-Za-z0-9_+./=-]{18,128}$/.test(appSecret))return denied;
        ownerChannel({enabled:true,source:'direct',scope,since:clock(),appId,appSecret,openId,
          recipientPin,request,clock});
        return {status:'ready'};
      }
      if(event?.action!=='directSmoke'||!hex(event?.proof)||
        Object.keys(event).some(k=>!['action','proof'].includes(k)))return denied;
      const proof=hash(event.proof);
      repo=store(cloud.database({throwOnNotFound:false}));
      claim=await repo.atomic(async tx=>{
        const row=await tx.get(key),now=clock();
        if(row?.type!=='direct_test'||row.scope!==scope||row.status!=='pending'||
          row.proof!==proof||!valid(row.created)||!valid(now)||now<row.created||
          now-row.created>=120000)return null;
        const notify=ownerChannel({enabled:true,source:'direct',scope,since:row.created,
          appId,appSecret,openId,recipientPin,request,clock});
        await tx.replace(key,{_id:key,type:'direct_test',scope,created:row.created,
          status:'sending',claimed:now});
        return {notify,now};
      });
      if(!claim)return denied;
    }catch{return {status:'unconfirmed'}}
    let status='unknown';
    try{
      status=await claim.notify(null,{source:'direct',kind:'smoke',id:null,
        revision:1,scope,time:claim.now});
    }catch{/* no second POST */}
    try{
      await repo.atomic(async tx=>{
        const row=await tx.get(key),completed=clock();
        check(row?.type==='direct_test'&&row.scope===scope&&row.status==='sending'&&
          row.claimed===claim.now&&valid(completed)&&completed>=claim.now);
        await tx.replace(key,{...row,completed,status});
      });
      return {status};
    }catch{return {status:'unconfirmed'}}
  };
}
