'use strict';
const labels={
  paused:['演练已暂停','开启演练','仅供两个测试微信使用。'],
  new:['等待顾客申请','申请进店权限','请用测试顾客微信提交申请。'],
  waiting:['等待店主核对','核对通过','请核对本场访客编号。'],
  granted:['已获得测试权限','确认模拟核对','店主确认后，90 秒内切回顾客微信。'],
  ready:['可以模拟进店','模拟开门','本次只模拟到店检测，约需 3 秒。'],
  sampling:['正在模拟检测','','请停留在本页。若刚才退出，请刷新核对结果。'],
  simulated:['模拟进店成功','','本场已完成，未操作门锁。'],
  closed:['授权已撤销','','请店主暂停演练。'],
  expired:['本场已过期','','请店主暂停演练，勿重复提交。'],
  uncertain:['结果待核实','','请先联系店主，勿重复操作。'],
  not_sent:['核对未通过','','未执行模拟进店，请联系店主。'],
  denied:['无法进入演练','','请使用原店主或测试顾客微信，扫最新预览码。'],
  unavailable:['暂时无法确认','','请刷新核对结果，无需重复操作。']
};
const ownerActions={paused:'resume',waiting:'approve',granted:'confirm'};
const guestActions={new:'request',ready:'begin'};

function page(wx,env,demoVersion=1){
  return {
    data:{title:'正在核对微信',busy:true},
    onLoad(){this.serial=0},
    onShow(){this.live=true;return this.refresh()},
    onHide(){
      this.live=false;this.serial++;this.current=null;
      if(this.release)this.release();
      this.setData({title:'正在核对微信',hint:'',button:'',owner:false,number:false,busy:true,active:false,note:''});
    },
    onUnload(){this.onHide()},
    async call(action,fields={}){
      try{
        const r=await wx.cloud.callFunction({name:'guest_dispatch',config:{env},
          data:{action,demoVersion,...fields}});
        return r.result||{};
      }catch{return {stage:'unavailable'}}
    },
    show(result){
      const stage=Object.hasOwn(labels,result.stage)?result.stage:'unavailable';
      const owner=result.owner===true;
      let [title,button,hint]=labels[stage];
      let action=(owner?ownerActions:guestActions)[stage];
      if(stage==='paused'&&!result.initial){action=null;hint='本次演练已结束。'}
      if(stage==='new'&&!owner)title='申请进店权限';
      if(stage==='ready'&&owner)hint='请在 90 秒内切回测试顾客微信。';
      if(stage==='simulated'&&owner){
        if(demoVersion===2)hint+=result.notice==='sent'?' 飞书已发送。':' 飞书送达待核实，请勿重复操作。';
        else hint+=result.preview?' 已生成通知预览。':' 通知预览待核实。';
      }
      this.current={action,version:result.version};
      const active=owner&&stage!=='paused';
      this.setData({owner,title,hint,button:action?button:'',busy:false,active,
        number:['waiting','granted','ready'].includes(stage),
        revoke:active&&['granted','ready','sampling','simulated','expired'].includes(stage)});
    },
    async refresh(){
      const seq=++this.serial;
      this.setData({busy:true,note:''});
      const result=await this.call('view');
      if(this.live&&seq===this.serial)this.show(result);
    },
    tap(){return this.perform(this.current?.action)},
    pause(){return this.perform('pause')},
    revoke(){return this.perform('revoke')},
    async perform(action){
      if(!this.live||this.data.busy||!action||!this.current)return;
      const seq=++this.serial;
      const valid=()=>this.live&&this.serial===seq;
      this.setData({busy:true,note:''});
      if(['pause','revoke'].includes(action)){
        let consent;
        try{consent=await wx.showModal({title:action==='pause'?'结束本次演练？':'撤销测试权限？',
          content:'本场不能重新开启，真实门锁不受影响。'})}catch{}
        if(!valid())return;
        if(!consent?.confirm){this.setData({busy:false});return}
      }
      if(action==='begin')this.setData({title:'正在模拟检测',hint:'预计约 3 秒，请停留在本页。',button:''});
      let result=await this.call(action,{version:this.current.version});
      if(!valid())return;
      if(action==='begin'&&result.stage==='sampling'&&typeof result.ticket==='string'){
        await new Promise(resolve=>{
          const timer=setTimeout(resolve,3200);
          this.release=()=>{clearTimeout(timer);resolve()};
        });
        this.release=null;
        if(!valid())return;
        result=await this.call('finish',{ticket:result.ticket});
        if(!valid())return;
      }
      const latest=await this.call('view');
      if(!valid())return;
      this.show(latest);
      if(['denied','inactive','unavailable','stale'].includes(result.stage))
        this.setData({note:'操作未确认，已重新读取记录。请以当前页面为准。'});
    }
  };
}
module.exports={page};
