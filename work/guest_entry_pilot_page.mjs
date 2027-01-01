import assert from 'node:assert/strict';
import {compose} from './guest_entry_store.mjs';

// Build a distinct, in-memory test client. Refuse template drift rather than
// shipping rehearsal wording alongside an actual device action.
function replace(text,from,to) {
  assert.equal(text.split(from).length,2,'门禁模板已改变，须重新核对');
  return text.replace(from,()=>to);
}

// Serialized into the test package. No device or server configuration here.
function pilotPage(base,scan) {
  const labels={
    pending:['正在核对门锁','请稍候，留在本页查看回执，不要重复操作。'],
    onsite:['等店主现场确认','请在门旁出示访客编号。单手机可切到店主微信核对，再切回顾客微信重新检测。'],
    ready:['确认进店','店主已确认。请确保门旁安全，点击后将真实开锁。'],
    unlocked:['门锁已解锁','请试着开门，进店后关好门，确认已回锁。'],
    failed:['设备返回开锁失败','请联系店主核对，请勿重复操作。'],
    not_sent:['未发送开锁指令','本次安全核验未通过，请联系店主。'],
    rescan:['正在复查门口信号','请靠近门把手，保持本页打开。'],
    finished:['本次测试已结束','请向店主核对现场结果。'],
    unavailable:['设备核对未通过','未发出指令，请联系店主。'],
    uncertain:['结果未确认','请勿重试，请店主立即查看门锁及操作记录。'],
    paused:['实锁测试已停用','请联系店主。']
  }
  labels.unconfirmed=labels.uncertain
  const status={not_sent:'未发送开锁指令',queued:'收到开锁请求，等待现场处理',reserved:'已预留，结果未确认，请核查现场',unlocked:'设备回执：已解锁，请确认回锁',
    failed:'设备返回失败，请核查现场',uncertain:'结果未知，勿重试，请立即核查现场'}
  return {...base,
    recordSignal(timing) {
      if(!timing||![timing.setupMs,timing.sampleMs].every(v=>Number.isFinite(v)&&v>=0))return
      this.signalTiming=timing
      this.showTiming()
    },
    showTiming() {
      if(!this.signalTiming)return
      const seconds=ms=>(ms/1000).toFixed(1)+' 秒'
      const {setupMs,sampleMs}=this.signalTiming
      this.setData({scanTiming:this.scanLabel+' · 启动 '+seconds(setupMs)+' · 采样 '+seconds(sampleMs)+
        ' · 云端往返 '+seconds(this.scanNetwork)})
    },
    onShow() {
      if(this.data.stage==='pending'&&this.ticket){
        this.suspended=false
        return this.send('status',{ticket:this.ticket})
      }
      return base.onShow.call(this)
    },
    async call(data) {
      const epoch=this.epoch
      const env=getApp().trialEnv
      if(!env || !wx.cloud)throw Error()
      if(!this.bound){wx.cloud.init({env,traceUser:false});this.bound=true}
      const start=Date.now()
      const {result}=await wx.cloud.callFunction({name:'guest_pilot',config:{env},data:{...data,pilotVersion:6}})
      if(!result || result.pilot!==true || result.rehearsal!==undefined)throw Error()
      if(this.epoch===epoch) {
        if(result.stage==='scan'||result.stage==='rescan') {
          this.scanLabel=result.stage==='scan'?'初测':'复查'
          this.scanNetwork=Math.max(0,Date.now()-start)
          this.signalTiming=null
          this.setData({scanTiming:''})
        } else if(data.action==='observe'||data.action==='signalReady') {
          this.scanNetwork+=Math.max(0,Date.now()-start)
          this.showTiming()
        }
      }
      if(this.epoch===epoch && result.stage==='owner')this.setData({receipt:(status[result.receipt]||
        (result.armed?'已现场确认，等待顾客点击':''))+(result.reason?' · '+result.reason:''),
        noticeWarning:result.notification==='failed'||result.noticeFailed?'飞书通知未确认送达，请现场核对。':
          result.notification==='pending'?'尚未确认通知送达。':''})
      return result
    },
    show(result) {
      base.show.call(this,result)
      const stage=result.stage
      this.confirmId=result.confirm
      this.signalUntil=Date.now()+(result.signalRemaining||0)
      const label=labels[stage]
      if(label)this.setData({title:label[0],hint:label[1]})
      if(stage==='ready')this.setData({needsScan:!result.signalRemaining})
      if(stage==='ready'&&!result.signalRemaining)this.setData({title:'请重新检测蓝牙',
        hint:this.target?'靠近门把手重新检测，检测后仍须手动确认。':'请重新填写蓝牙目标，检测后仍须手动确认。'})
      if(stage==='not_sent'&&result.reason)this.setData({hint:result.reason+'，请联系店主。'})
      if(result.noticeFailed)this.setData({hint:this.data.hint+' 飞书未确认送达，请联系店主。'})
      if(result.noticePending)this.setData({hint:this.data.hint+' 正在通知店主。'})
      if(stage==='onsite'||stage==='pending'||result.noticePending)this.poll=setTimeout(()=>this.send('status',{ticket:this.ticket}),1200)
      if(stage==='rescan') {
        const epoch=this.epoch
        const finish=r=>{
          if(epoch!==this.epoch||this.data.stage!=='rescan')return
          this.recordSignal(r.timing)
          this.stop=null
          if(r.error||!(r.median>=-80)){
            this.setData({stage:'ready',title:'蓝牙复查未通过',hint:'未发送指令。'+(r.error||'请靠近门把手后再点开锁。')})
            return
          }
          this.send('signalReady',{ticket:this.ticket,confirm:this.confirmId,
            challenge:result.challenge,observed:true}).then(()=>{
            if(this.epoch===epoch+1&&this.data.stage==='ready'&&this.confirmId&&
              Date.now()<this.signalUntil)this.unlockOnce()
          })
        }
        if(!this.target){
          this.setData({stage:'retry',title:'请重新检测',configured:false,hint:'请重新输入测试目标。'})
          return
        }
        this.stop=scan(wx,this.target,finish)
      }
    },
    next(e) {
      const {action}=e.currentTarget.dataset
      if(action==='request'||action==='cancel')this.send(action,{ticket:this.ticket})
    },
    manage(e) {
      const {action,id,request}=e.currentTarget.dataset
      const {session,version}=this
      const run=()=>{
        if(this.session!==session || this.version!==version || this.data.stage!=='owner')return
        this.send(action,{version,...(id?{id}:{}),...(request?{request}:{})})
      }
      if(action==='pause')return run()
      const names={arm:'允许这次真实开锁？',approve:'授权此测试顾客？',refuse:'拒绝申请？',
        block:'加入黑名单？',unblock:'移出黑名单？',revoke:'撤销授权？',resume:'开启现场测试？'}
      if(!names[action])return
      wx.showModal({title:names[action],content:action==='arm'?
        '请当面核对访客 '+id+'，确认门旁安全。顾客须在限时内亲自点击，最多开锁一次。':
        '仅影响本场测试，此操作不会开锁。',success:r=>{if(r.confirm)run()}})
    },
    unlockOnce() {
      const {ticket,confirmId,epoch}=this
      if(!ticket||!confirmId||this.data.busy||this.data.stage!=='ready')return
      if(Date.now()>=this.signalUntil){
        if(!this.target)return this.setData({hint:'请先填写完整的蓝牙目标。'})
        return this.send('refreshSignal',{ticket,confirm:confirmId})
      }
      wx.showModal({title:'现在真实开锁？',content:'仅限店主在场测试。确认门旁安全后再继续。',confirmText:'确认开锁',
        success:r=>{
          if(!r.confirm||this.epoch!==epoch||this.data.stage!=='ready'||this.data.busy)return
          clearInterval(this.tick)
          this.confirmId=null
          this.send('unlock',{ticket,confirm:confirmId})
        }})
    }
  }
}

export async function composePilot(original,env) {
  const files=await compose(original,env);
  const page='mini/pages/door/entry';
  const home='mini/pages/home.wxml';
  files.set(home,replace(files.get(home),'仅限演练 · 不开锁 →','现场实锁测试 →'));
  let js=files.get(page+'.js');
  js=replace(js,'Page({','const base = ({');
  js=replace(js,'const { scan }','const { scanForEntry: scan }');
  js=replace(js,'请在门把手旁保持 8 秒。','请靠近门把手。信号稳定后会自动完成检测。');
  js=replace(js,"r.error ? '未取得稳定信号，请检查蓝牙权限和测试目标。' :","r.error ||");
  js=replace(js,'if (r.error || !(r.median >= -80))', 'this.recordSignal(r.timing)\n        if (r.error || !(r.median >= -80))');
  const start=js.indexOf('  async call(data) {');
  const end=js.indexOf('  scheduleOwner() {');
  assert(start>0 && end>start);
  js=js.slice(0,start)+js.slice(end);
  js=replace(js,"'waiting','ready','contact'","'waiting','onsite','rescan','ready','contact'");
  js=replace(js,"['ready','scan','contact']","['ready','rescan','scan','contact']");
  js=replace(js,'未确认结果，请联系店主核对。','结果未确认，请勿重试。请店主核对现场及操作记录。');
  js=replace(js,"'模拟进店成功，门锁没有动作。'","'请联系店主核对。'");
  js=js.replaceAll('演练','现场测试').replaceAll('模拟进店','申请进店');
  files.set(page+'.js',js+'\nPage(('+pilotPage.toString()+')(base,scan))\n');
  let view=files.get(page+'.wxml');
  for(const [from,to] of [
    ["(!configured && (stage === 'recheck'", "(!configured && (stage === 'ready' || stage === 'recheck'"],
    ['<view wx:if="{{id}}" class="lead">访客编号', '<view wx:if="{{scanTiming && stage !== \'guest\'}}" class="door-sub">{{scanTiming}}</view>\n    <view wx:if="{{id}}" class="lead">访客编号'],
    ['到店演练 / 不开锁','实锁测试 / 仅限店主在场'],
    ['开启本次演练','开启本次测试'],
    ['只在手机上监听 8 秒','信号稳定时约 3 秒完成，最多采样 8 秒'],
    ['开始检测 · 8 秒','开始检测'],
    ['紧急停用演练','紧急停用测试'],
    ['演练中 · 仅限测试微信','实锁测试 · 仅限测试微信'],
    ['今日模拟进店<view class="big">{{today}}','测试额度<view class="big">最多一次'],
    ['<view class="tools"><text>','<view class="lead">{{receipt}}</view><view class="hint">{{noticeWarning}}</view><view class="tools"><text>'],
    ['<view class="buttons">','<button wx:if="{{item.armRequest}}" disabled="{{busy}}" bindtap="manage" data-id="{{item.id}}" data-request="{{item.armRequest}}" data-action="arm">已当面核对 · 允许本次实锁测试</button><view class="buttons">'],
    ['核对通过。请手动点击下方按钮完成演练，门不会打开。','开锁前如需复查蓝牙，手机会自动检测。请留在门旁。'],
    ['data-action="simulate" bindtap="next">模拟进店',`bindtap="unlockOnce">{{needsScan ? '重新检测蓝牙' : '真实开锁一次'}}`],
    ['之后手动点击模拟进店','等店主现场确认后手动开锁'],
    ["'蓝牙验证剩余 '","(stage === 'ready' || stage === 'rescan') ? '开门操作剩余 ' : '本次验证剩余 '"],
    ['演练记录','授权与管理记录']
  ])view=replace(view,from,to);
  view=view.replace(/ *<button [^\n]*data-filter="simulated"[^\n]*\n/,'').replaceAll('演练','现场测试');
  assert(!/guest_trial|模拟|演练|data-action="simulate"/.test(view+js));
  files.set(page+'.wxml',view);
  return files;
}
