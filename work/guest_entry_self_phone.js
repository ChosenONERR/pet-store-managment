'use strict';
const {parseTarget}=require('./guest_ble_probe/mini/samples');
const {scanForEntry}=require('./guest_ble_probe/mini/scanner');
const {describeEntry}=require('./guest_entry_self_page');

function fingerprint(value,salt,sha256) {
  const target=parseTarget(value);
  return target?sha256([salt,target.type,target.value].join(':')):'';
}

// A positive hint only permits opening the adapter. It never authorizes a visit.
function precheck(wx,allowed){
  if(!wx.getSetting||!wx.getPrivacySetting)return;
  let privacy=false,scope=false;
  try{
    wx.getSetting({success:r=>{
      scope=r?.authSetting?.['scope.bluetooth']===true;
      if(privacy&&scope)allowed();
    }});
    wx.getPrivacySetting({success:r=>{
      privacy=r?.needAuthorization===false;
      if(privacy&&scope)allowed();
    }});
  }catch{/* Unknown permissions use the regular flow after the server reply. */}
}
let guestHint=0;
function choicePage(wx){
  return {
    onShow(){
      guestHint=0;
      const check=this.check={};
      precheck(wx,()=>{if(this.check===check)check.at=Date.now()});
    },
    chooseGuest(){guestHint=this.check?.at||0},
    onHide(){this.check=null},
    onUnload(){this.check=null}
  };
}

// The scanner takes over an already opened or pending adapter only on stage=scan.
let adapterGeneration=0;
function prepare(wx,hint){
  let generation,pending=false,opened=false,finished=false,reader,timeout;
  function cancel(){
    if(finished)return;
    finished=true;
    clearTimeout(timeout);
    if(opened&&generation===adapterGeneration)wx.closeBluetoothAdapter({});
  }
  function start(){
    if(finished||pending)return;
    try{
      if(wx.getAppAuthorizeSetting().bluetoothAuthorized!=='authorized'||
          wx.getSystemSetting().bluetoothEnabled!==true)return;
      pending=true;
      generation=++adapterGeneration;
      timeout=setTimeout(cancel,5000);
      wx.openBluetoothAdapter({
        success(){
          if(generation!==adapterGeneration)return;
          opened=true;
          if(reader)return reader.success();
          if(finished)wx.closeBluetoothAdapter({});
        },
        fail(error){
          pending=false;
          if(reader)reader.fail(error);
          else cancel();
        }
      });
    }catch{cancel()}
  }
  const age=Date.now()-hint;
  if(hint&&age>=0&&age<5000)start();
  else precheck(wx,start);
  return {cancel,parallel:()=>!!reader,take(options){
    if(finished||!pending){
      cancel();
      ++adapterGeneration;
      return wx.openBluetoothAdapter(options);
    }
    finished=true;
    clearTimeout(timeout);
    reader=options;
    if(opened)reader.success();
  }};
}

// Filter inside the phone. The scanner sees a fixed alias and still detects mixed devices.
function listen(wx,match,sha256,done,adapter) {
  let listener;
  const api={
    openBluetoothAdapter:o=>adapter?adapter.take(o):wx.openBluetoothAdapter(o),
    closeBluetoothAdapter:o=>wx.closeBluetoothAdapter(o),
    startBluetoothDevicesDiscovery:o=>wx.startBluetoothDevicesDiscovery(o),
    stopBluetoothDevicesDiscovery:o=>wx.stopBluetoothDevicesDiscovery(o),
    onBluetoothDeviceFound(fn){
      listener=event=>{
        const devices=[];
        for(const d of event?.devices||[]){
          if(typeof d?.deviceId!=='string'||!d.deviceId)continue;
          if([d.deviceId,d.localName,d.name].some(value=>value&&
            fingerprint(value,match.salt,sha256)===match.digest))
            devices.push({deviceId:d.deviceId,localName:'MATCH_LOCAL01',RSSI:d.RSSI});
        }
        if(devices.length)fn({devices});
      };
      wx.onBluetoothDeviceFound(listener);
    },
    offBluetoothDeviceFound:()=>wx.offBluetoothDeviceFound(listener)
  };
  return scanForEntry(api,parseTarget('MATCH_LOCAL01'),done);
}

const events={request:'申请进店',approve:'核对通过',refuse:'申请未通过',simulated:'模拟进店成功',
  pause:'暂停入口',resume:'开启入口',revoke:'撤销授权',block:'加入黑名单',unblock:'解除黑名单',limited:'已限频'};
const stateNames={granted:'已授权',new:'未授权',blocked:'已拉黑'};
function phonePage(wx,env,sha256,scan=listen) {
  return {
    data:{stage:'loading',title:'正在核对微信身份',busy:false,seconds:0,detail:''},
    onLoad(){this.seq=0;this.active=false;},
    onShow(){
      if(this.active)return;
      this.active=true;
      this.clock=setInterval(()=>this.tick(),500);
      return this.send('enter');
    },
    onHide(){
      this.active=false;
      this.seq++;
      clearInterval(this.clock);
      clearTimeout(this.poll);
      this.preparing?.cancel();
      this.preparing=null;
      if(this.cancelScan)this.cancelScan();
      this.cancelScan=this.ticket=this.board=this.digest=this.deadline=this.fresh=null;
      this.setData({stage:'loading',title:'正在核对微信身份',busy:false,action:'',hint:'',
        detail:'',seconds:0,history:[],member:null,visitor:'',timing:''});
    },
    onUnload(){this.onHide();},
    tick(){
      if(!this.deadline||!this.active)return;
      const now=Date.now(),seconds=Math.max(0,Math.ceil((this.deadline-now)/1000));
      if(this.data.seconds!==seconds)this.setData({seconds});
      if(this.data.busy)return;
      if(!seconds&&['ready','waiting','contact'].includes(this.data.stage)){
        clearTimeout(this.poll);
        this.display({stage:'expired'});
      }else if(this.data.action==='confirm'&&now>=this.fresh){
        this.setData(describeEntry({stage:'ready',stale:true}));
      }
    },
    display(result){
      const {stage,remaining,id}=result;
      this.deadline=remaining?Date.now()+remaining:null;
      this.setData({stage,busy:false,visitor:id||'',detail:'',
        seconds:remaining?Math.ceil(remaining/1000):0,...describeEntry(result)});
    },
    fail(title,hint){
      this.deadline=null;
      this.setData({stage:'error',title,hint,busy:false,visitor:'',seconds:0,
        label:'重新进入',action:'retry',detail:''});
    },
    owner(result){
      this.board=result;
      const member=result.members[0]||null;
      const history=result.history.map(e=>({key:e.revision,text:events[e.kind]||'演练操作',
        time:new Date(e.time+28800000).toISOString().slice(11,19)}));
      this.deadline=null;
      this.setData({stage:'owner',busy:false,paused:result.paused,configured:result.configured,
        visitor:'',member:member?{id:member.id,state:member.state,waiting:member.waiting,
          status:member.waiting?'待核对':stateNames[member.state]}:null,history,detail:''});
      if(!result.paused)this.poll=setTimeout(()=>this.send('dashboard'),3000);
    },
    targetInput(e){
      this.digest=fingerprint(e.detail.value,this.board.salt,sha256);
    },
    manage(e){
      if(!this.active||this.data.busy||this.data.stage!=='owner')return;
      const {action}=e.currentTarget.dataset;
      const b=this.board,m=b.members[0],fields={version:b.version};
      if(action==='resume'&&!b.configured){
        if(!this.digest)return this.setData({detail:'请填写完整蓝牙名称或地址，检查后再开启。'});
        fields.digest=this.digest;
      }
      if(!['pause','resume'].includes(action)){
        if(!m)return;
        fields.id=m.id;
        if(m.waiting)fields.request=m.request;
      }
      return this.send(action,fields);
    },
    tap(e){
      const {action}=e.currentTarget.dataset;
      if(!this.active||this.data.busy||!action||action!==this.data.action)return;
      if(action==='retry'||action==='recheck')return this.send('enter');
      const command={apply:'request',cancel:'cancel',confirm:'simulate'}[action];
      if(command&&this.ticket)return this.send(command,{ticket:this.ticket});
    },
    observe(r,seq){
      this.display({stage:'scan',rechecking:r.rechecking});
      const finish=value=>{
        if(!this.active||this.seq!==seq)return;
        this.cancelScan=null;
        if(value.error||!Number.isFinite(value.median)||value.median< -80||value.median>=0){
          const message=/MAC|目标/.test(value.error||'')?'未识别到唯一的门口信号，请靠近门把手重试，或请店主核对设置。':
            value.error||'信号偏弱，请靠近门把手再试。';
          return this.display({stage:'retry',message});
        }
        this.setup=value.timing?.setupMs;
        this.sample=value.timing?.sampleMs;
        return this.send('observe',{ticket:r.ticket,observed:true});
      };
      this.cancelScan=scan(wx,r,sha256,finish);
    },
    async send(action,fields={}){
      if(!this.active)return;
      clearTimeout(this.poll);
      const seq=++this.seq,started=Date.now();
      const background=['dashboard','status'].includes(action);
      if(!background)this.setData({busy:true,detail:''});
      if(action==='enter'||action==='begin')this.setData({timing:''});
      try {
        const {result:r}=await wx.cloud.callFunction({name:'guest_self',config:{env},
          data:{selfVersion:1,action,...fields}});
        if(!this.active||seq!==this.seq)return;
        if(!r||r.selfVersion!==1)throw Error();
        if(r.stage==='denied')return this.fail('暂时无法进入',
          r.code==='ACCOUNT'?'请用原店主或测试顾客微信扫码。':'请用最新预览码重试，若仍失败请反馈编号 '+(r.code||'D1')+'。');
        if(r.stage==='stale')return this.send('dashboard');
        if(r.stage==='owner')return this.owner(r);
        if(r.ticket)this.ticket=r.ticket;
        if(r.stage==='scan'){
          this.checkStart=started;
          this.checkMs=Date.now()-started;
          return this.observe({...r,rechecking:action==='begin'},seq);
        }
        if(r.stage==='recheck'||(r.stage==='ready'&&r.fresh<=0))return this.send('begin');
        if(r.stage==='ready')this.fresh=started+r.fresh;
        if(action==='observe'&&Number.isFinite(this.sample)&&Number.isFinite(this.setup)){
          const now=Date.now(),sec=ms=>(ms/1000).toFixed(1)+' 秒';
          this.setData({timing:'核对 '+sec(this.checkMs)+' · 蓝牙启动 '+sec(this.setup)+
            '\n采样 '+sec(this.sample)+' · 提交 '+sec(now-started)+'\n检测合计 '+sec(now-this.checkStart)});
        }
        this.display(r);
        if(r.stage==='waiting')this.poll=setTimeout(()=>this.send('status',{ticket:r.ticket}),1800);
      }catch{
        if(this.active&&seq===this.seq)this.fail('本次操作未确认','请检查网络后重新进入。不会自动重发进店确认。');
      }
    }
  };
}
module.exports={phonePage,fingerprint,listen,choicePage,prepare};
