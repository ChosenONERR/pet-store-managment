'use strict';
const {accessClient}=require('./guest_entry_access_client');
const guest={
  loading:['正在核对微信身份','请稍候。'],
  new:['申请进店权限','申请有效期为 5 分钟。店主核对后，可在这里查看审批结果。'],
  waiting:['等待店主核对','请让店主核对下方访客编号。切换微信后，可重新扫码查看进度。'],
  granted:['已获得测试权限','本次审批已保存。可退出后重新扫码，核对权限是否保留。'],
  paused:['测试尚未开启','请店主先开启授权测试。'],
  blocked:['暂时无法申请','请联系店主核对。'],
  cancelled:['已撤回申请','刷新后可重新申请。'],
  stale:['申请状态已变化','请刷新后重新核对。'],
  denied:['无法进入测试','请使用原店主或测试顾客微信，检查是否扫了最新预览码。'],
  unavailable:['暂时无法确认','请刷新核对结果，系统不会自动重发操作。']
};
const titles={approve:'核对通过',refuse:'拒绝',block:'拉黑',unblock:'解除拉黑',revoke:'撤销授权',
  resume:'开启授权测试',pause:'暂停测试'};
const events={request:'提交申请',cancel:'撤回申请',approve:'已授权',refuse:'已拒绝',block:'已拉黑',
  unblock:'已解除拉黑',revoke:'已撤权',pause:'已暂停',resume:'已开启'};
const states={waiting:'待核对',new:'未授权',granted:'已授权',blocked:'黑名单'};
const actions={waiting:['refuse','approve'],new:['block'],granted:['block','revoke'],blocked:['unblock']};
const name=id=>id?'访客 '+id.slice(1).padStart(4,'0'):'全店';
const tabs=[{key:'waiting',label:'待审批'},{key:'members',label:'顾客权限'},{key:'log',label:'操作记录'}];
function page(wx,env){
  return {
    data:{stage:'loading',title:guest.loading[0],hint:'',tabs,tab:'waiting',rows:[],busy:false},
    onLoad(){
      this.sequence=0;
      this.client=accessClient({cloud:wx.cloud,env,display:r=>this.display(r)});
    },
    onShow(){
      this.live=true;
      this.setData({tab:'waiting',note:'',rows:[],busy:false});
      return this.refresh();
    },
    onHide(){
      this.live=false;this.sequence++;this.client.hide();clearInterval(this.timer);
      this.setData({stage:'loading',title:guest.loading[0],hint:'',number:'',rows:[],note:'',busy:false});
    },
    onUnload(){this.onHide()},
    refresh(){
      if(!this.live||this.data.busy)return;
      this.sequence++;
      this.setData({busy:true,note:''});
      return this.client.show();
    },
    display(r){
      if(!this.live)return;
      clearInterval(this.timer);
      if(r.stage==='owner'){
        this.setData({stage:'owner',enabled:r.enabled,modeVersion:r.version,rows:[],busy:true});
        return this.list(this.data.tab);
      }
      const stage=Object.hasOwn(guest,r.stage)?r.stage:'unavailable';
      const [title,normal]=guest[stage];
      const hint=stage==='denied'?({
        CONFIG:'联调配置未通过校验（A1）。请联系店主。',
        CONTEXT:'微信身份或云环境未核实（A2）。请退出小程序后重新扫码。',
        INPUT:'微信请求格式未通过校验（A3）。请核对当前预览版本。',
        ACCOUNT:'当前微信不在测试名单内（A4）。请切换到原测试微信。'
      }[r.code]||normal):normal;
      this.setData({stage,title,hint,number:r.id?name(r.id):'',seconds:0,busy:false});
      if(stage==='waiting'){
        const until=Date.now()+r.remaining;
        const tick=()=>{
          const seconds=Math.max(0,Math.ceil((until-Date.now())/1000));
          if(!seconds)clearInterval(this.timer);
          if(this.live)this.setData({seconds});
        };
        this.timer=setInterval(tick,1000);tick();
      }
    },
    async guestTap(){
      if(!this.live||this.data.busy||!['new','waiting'].includes(this.data.stage))return;
      this.setData({busy:true});
      const gen=this.sequence;
      const r=await (this.data.stage==='new'?this.client.request():this.client.withdraw());
      if(!r&&gen===this.sequence&&this.live)this.setData({busy:false});
    },
    async list(tab,cursors=[]){
      const seq=++this.sequence;
      this.setData({busy:true,tab,rows:[],more:false,previous:false});
      const r=await this.client.list(tab,{before:cursors[cursors.length-1]});
      if(!this.live||this.sequence!==seq)return;
      if(r.stage!=='list'){
        this.setData({busy:false,note:'列表读取失败，请刷新核对。'});return;
      }
      this.cursors=cursors;
      this.before=r.before;
      const rows=r.rows.map(item=>({
        ...item,name:name(item.id),label:item.state?states[item.state]:events[item.kind],
        time:new Date(item.at+28800000).toISOString().slice(5,19).replace('T',' '),
        buttons:(actions[item.state]||[]).map(key=>({key,label:titles[key]}))
      }));
      this.setData({rows,more:!!r.before,previous:cursors.length>0,enabled:r.enabled,modeVersion:r.modeVersion,busy:false});
    },
    navigate(event){
      if(!this.live||this.data.busy||this.data.stage!=='owner')return;
      const key=event.currentTarget.dataset.tab;
      this.setData({note:''});
      if(key==='next'&&this.before)return this.list(this.data.tab,[...this.cursors,this.before]);
      if(key==='prev'&&this.cursors.length)return this.list(this.data.tab,this.cursors.slice(0,-1));
      if(tabs.some(t=>t.key===key))return this.list(key);
    },
    async manage(event){
      if(!this.live||this.data.busy||this.data.stage!=='owner')return;
      const {key,pos}=event.currentTarget.dataset;
      const row=this.data.rows[pos],mode=key===(this.data.enabled?'pause':'resume');
      if(!mode&&(!row||!row.buttons.some(b=>b.key===key)))return;
      const version=this.data.modeVersion,seq=this.sequence;
      this.setData({busy:true,note:''});
      const content=mode?(key==='pause'?'未处理的申请将失效，已有测试授权保留。':'仅原测试顾客可申请，无法开锁。'):
        '请核对 '+row.name+'。本次操作仅影响测试权限。';
      const ok=await new Promise(resolve=>wx.showModal({title:titles[key],content,
        success:r=>resolve(r.confirm===true),fail:()=>resolve(false)}));
      if(!this.live||this.sequence!==seq)return;
      if(!ok){this.setData({busy:false});return}
      const r=await (mode?(key==='pause'?this.client.pause():this.client.resume(version)):
        this.client.decide(key,row));
      if(!this.live||this.sequence!==seq)return;
      this.setData({note:['saved','paused','enabled'].includes(r.stage)?'已保存 · '+titles[key]:
        r.stage==='stale'?'状态已变化，请核对最新记录。':'结果未确认，请查看操作记录，勿重复提交。'});
      await this.list(key==='approve'?'members':this.data.tab);
    }
  };
}
module.exports={page};
