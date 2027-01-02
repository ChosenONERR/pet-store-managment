'use strict';
const {phonePage,prepare,listen}=require('./guest_entry_self_phone');
const views={
  witness:['请店主当面核对','到店后请店主重新核对。通过后刷新，再点「我要开门」。','刷新状态','refresh'],
  completed:['本场已完成一次模拟','本场额度已用完，未操作真实门锁。','查看状态','refresh'],
  ended:['本场演练已结束','已超过本次演练时间，未操作真实门锁。','查看状态','refresh'],
  new:['首次进店，先申请权限','可以提前申请，无需在店门口。店主核对通过后，下次到店无需重复申请。','申请进店权限','apply'],
  waiting:['等待店主核对','申请已提交。请向店主提供访客编号，授权后到店再点「我要开门」。','撤回申请','cancel'],
  refused:['申请未通过','请联系店主核对身份后再申请。','重新申请','apply'],
  cancelled:['申请已撤回','可在到店前重新申请。','重新申请','apply'],
  granted:['已获得进店权限','请站在店门旁并打开蓝牙。点击后预计约 10 秒，检测通过就会模拟进店。','我要开门','open'],
  checking:['正在核对进店权限','开门预计约 10 秒，请耐心等待。'],
  scan:['正在验证到店信息','预计需要约 8 秒，请靠近门把手，保持页面打开。'],
  submitting:['正在模拟开门','检测已通过，正在确认本次结果。请勿重复操作。'],
  done:['模拟进店成功','本次演练已完成，没有操作真实门锁。','返回进店页','refresh'],
  retry:['未通过到店检测','请靠近门把手，打开手机蓝牙后重试。','我要开门','open'],
  expired:['本次检测已失效','请重新查看进店权限后再试。','查看进店权限','refresh'],
  paused:['自助进店已暂停','请联系店主。','刷新状态','refresh'],
  blocked:['暂时无法进店','请联系店主核对。','刷新状态','refresh'],
  limited:['请稍后再试','已达到进店频率限制。倒计时结束后可刷新状态。','刷新状态','refresh']
};
const sec=ms=>(ms/1000).toFixed(1)+' 秒';
function tapPage(wx,env,sha,scan=listen,supervised=false){
  const {onShow,onHide,onUnload,owner,manage,fail}=phonePage(wx,env,sha);
  const channel=supervised?'guest_guard':'guest_tap',version=supervised?2:1;
  return {
    data:{stage:'loading',title:'正在查看进店权限',busy:false,seconds:0,detail:''},
    onLoad(){this.active=false;this.seq=0},
    onShow,onUnload,owner,manage,fail,
    onHide(){
      onHide.call(this);
      this.started=null;
      this.setData({title:'正在查看进店权限'});
    },
    tick(){
      if(!this.active)return;
      if(this.data.stage==='scan'&&Date.now()-this.started>=8000&&!this.slow){
        this.slow=true;
        this.setData({hint:'正在确认门口信号，请保持页面打开，再稍等片刻。'});
      }
      if(!this.deadline)return;
      const seconds=Math.max(0,Math.ceil((this.deadline-Date.now())/1000));
      if(this.data.seconds!==seconds)this.setData({seconds});
      if(!seconds&&this.data.stage==='waiting'&&!this.data.busy){
        clearTimeout(this.poll);
        this.show({stage:'expired'});
      }
    },
    show({stage,remaining,id,ticket,message}){
      if(!views[stage])return this.fail('暂时无法确认','请重新进入查看权限。');
      const [title,hint,label='',action='']=views[stage];
      this.ticket=stage==='waiting'?ticket:null;
      this.deadline=remaining?Date.now()+remaining:null;
      this.setData({stage,title,hint:message||hint,action,label,busy:!action,visitor:id||'',
        seconds:remaining?Math.ceil(remaining/1000):0,detail:''});
    },
    tap(e){
      const action=e.currentTarget.dataset.action;
      if(!this.active||this.data.busy||!action||action!==this.data.action)return;
      if(action==='open')return this.send('begin');
      if(action==='apply')return this.send('request');
      if(action==='cancel'&&this.ticket)return this.send('cancel',{ticket:this.ticket});
      if(action==='refresh'||action==='retry')return this.send('enter');
    },
    sample(r,seq,adapter){
      this.show({stage:'scan'});
      let finished=false;
      const finish=value=>{
        if(finished||!this.active||this.seq!==seq)return;
        finished=true;
        this.cancelScan=null;
        if(value.error||!Number.isFinite(value.median)||value.median< -80||value.median>=0){
          const message=/MAC|目标/.test(value.error||'')?'未确认门口信号，请靠近门把手重试。':
            value.error||'信号偏弱，请靠近门把手再试。';
          return this.show({stage:'retry',message});
        }
        if(Date.now()-this.started>=15000||Date.now()<this.started)return this.show({stage:'expired'});
        this.show({stage:'submitting'});
        this.sampleMs=value.timing?.sampleMs;
        return this.send('observe',{ticket:r.ticket,observed:true});
      };
      const cancel=scan(wx,r,sha,finish,adapter);
      if(!finished)this.cancelScan=cancel;
    },
    async send(action,fields={}){
      if(!this.active)return;
      clearTimeout(this.poll);
      const seq=++this.seq;
      const polling=action==='enter'&&this.data.stage==='waiting';
      let adapter;
      try{
        if(action==='begin'){
          this.started=Date.now();
          this.slow=false;
          this.show({stage:'checking'});
          adapter=this.preparing=prepare(wx,0);
        }else if(!polling&&action!=='dashboard')this.setData({busy:true,detail:'',timing:''});
        const {result:r}=await wx.cloud.callFunction({name:channel,config:{env},
          data:{tapVersion:version,action,...fields}});
        if(!this.active||this.seq!==seq)return;
        if(r?.tapVersion!==version)throw Error();
        if(r.stage==='denied')return this.fail('暂时无法进入',r.code==='ACCOUNT'?
          '请使用原店主或测试顾客微信。':'请重新查看进店权限，未自动重试。');
        if(r.stage==='stale')return this.send('dashboard');
        if(r.stage==='owner'){
          if(supervised)this.setData({finished:r.finished,expired:r.expired,verifySeconds:r.verifySeconds});
          return this.owner(r);
        }
        if(r.stage==='scan'){
          if(action!=='begin'||!r.ticket||!r.digest||!r.salt)throw Error();
          if(Date.now()-this.started>=15000)return this.show({stage:'expired'});
          return this.sample(r,seq,adapter);
        }
        if(r.stage==='done'){
          if(action!=='observe')throw Error();
          const elapsed=Date.now()-this.started;
          this.setData({timing:'本次用时 '+sec(elapsed)+(Number.isFinite(this.sampleMs)?' · 蓝牙采样 '+sec(this.sampleMs):'')});
        }
        this.show(r);
        if(r.stage==='waiting')this.poll=setTimeout(()=>this.send('enter'),2500);
      }catch{
        if(this.active&&this.seq===seq)this.fail('本次操作未确认',
          '请重新进入查看状态，系统不会自动重发。');
      }finally{
        adapter?.cancel();
        if(this.preparing===adapter)this.preparing=null;
      }
    }
  };
}
module.exports={tapPage};
