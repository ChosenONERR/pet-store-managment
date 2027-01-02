import {createHash} from 'node:crypto';
import {guestNotice} from './guest_entry_notice.js';

const base='https://open.feishu.cn/open-apis/';
const businessText={
  request:'访客 0001 申请进店，请在无锁联调 02 中核对。申请 5 分钟内有效。',
  simulated:'访客 0001 模拟进店成功，未操作门锁。',
  revoke:'已撤销访客 0001 的演练权限。',
  timeout:'模拟超时告警。测试请求已冻结，未重试，未操作门锁。'
};
const channels={
  business:Object.keys(businessText),
  direct:['smoke'],
  access:['request','pause','resume','block','revoke'],
  dispatch:['unlocked','failed','uncertain','not_sent']
};
const digest=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const validTime=t=>Number.isSafeInteger(t)&&t>0&&t<4000000000000;

// One bot, one pre-verified private recipient. No CLI, env lookup, groups or fallback.
// Create separately in the permission host and the private execution host.
export function ownerChannel({enabled,source,scope,since,appId,appSecret,openId,recipientPin,
  request,clock=Date.now}={}){
  if(enabled!==true||!Object.hasOwn(channels,source)||!validTime(since)||
      typeof scope!=='string'||!/^[a-f0-9]{64}$/.test(scope)||
      typeof appId!=='string'||!/^cli_[A-Za-z0-9]+$/.test(appId)||
      typeof appSecret!=='string'||!appSecret.trim()||
      typeof openId!=='string'||!/^ou_[a-zA-Z0-9_-]+$/.test(openId)||
      recipientPin!==digest([appId,openId])||typeof request!=='function')throw Error('店主私聊配置未核验');

  async function post(path,body,budget,token){
    const controller=new AbortController();
    let timer;
    try{
      const send=async()=>{
        const headers={'Content-Type':'application/json'};
        if(token)headers.Authorization='Bearer '+token;
        const r=await request(base+path,{method:'POST',headers,body:JSON.stringify(body),
          redirect:'error',signal:controller.signal});
        if(r?.status!==200)throw Error();
        return r.json();
      };
      return await Promise.race([send(),new Promise((_,reject)=>{
        timer=setTimeout(()=>{controller.abort();reject(Error())},budget);
      })]);
    }finally{clearTimeout(timer)}
  }
  let cached,pending;
  async function getToken(now){
    if(cached&&cached.from<=now&&now<cached.until)return cached.token;
    if(!pending)pending=post('auth/v3/tenant_access_token/internal',
      {app_id:appId,app_secret:appSecret},['direct','business'].includes(source)?3000:1000).then(r=>{
      const token=r?.tenant_access_token;
      if(r?.code!==0||typeof token!=='string'||!/^\S+$/.test(token)||
        !Number.isSafeInteger(r.expire)||r.expire<=60)throw Error();
      cached={token,from:now,until:now+(Math.min(r.expire,7200)-60)*1000};
      return token;
    }).finally(()=>{pending=null});
    return pending;
  }
  // The existing access service also passes display text. Rebuild from bounded fields only.
  return async function notifyOwner(_text,event){
    let sending=false;
    try{
      const now=clock();
      if(!validTime(now)||event?.source!==source||event.scope!==scope||
        !channels[source].includes(event.kind)||!validTime(event.time)||
        event.time<since||event.time>now||now-event.time>=15000)return 'failed';
      const {kind,id,time,revision,reason}=event;
      if(source==='direct'&&(revision!==1||id!==null))return 'failed';
      if(source==='business'&&(id!=='g1'||!Number.isSafeInteger(revision)||revision<1))return 'failed';
      const text=source==='business'?'【无锁演练】宠速星 · 顾客门禁\n'+businessText[kind]:source==='direct'?
        '【无锁直发测试】宠速星 · 顾客门禁\n这条私聊由云函数直接发送，无需店内电脑转发。\n没有真实进店申请，未操作门锁。':
        guestNotice({kind,id,time,revision,reason});
      const uuid=digest([scope,source,revision,kind,id,time]).slice(0,40);
      const token=await getToken(now);
      const at=clock();
      if(!validTime(at)||at<now||at-time>=15000)return 'failed';
      sending=true;
      const result=await post('im/v1/messages?receive_id_type=open_id',{
        receive_id:openId,msg_type:'text',content:JSON.stringify({text}),uuid
      },['direct','business'].includes(source)?3500:1500,token);
      if(Number.isInteger(result?.code)&&result.code!==0){cached=null;return 'failed'}
      return result?.code===0&&typeof result.data?.message_id==='string'&&
        result.data.message_id.trim()?'sent':'unknown';
    }catch{return sending?'unknown':'failed'}
  };
}
