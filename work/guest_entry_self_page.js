'use strict';

function describeEntry(screen) {
  const options = {
    idle:['门口进店','请扫描门口的顾客进店码。','模拟扫码','retry'],
    scan:screen.rechecking
      ? ['正在重新检测','上次信号已过期。请靠近门把手，检测通过后再点确认。']
      : ['正在检测门口信号','请打开手机蓝牙，靠近门把手，保持本页打开。'],
    contact:['首次到店，请先申请','请向店主出示访客编号。授权后，下次来店可直接验证进店。','申请进店','apply'],
    waiting:['等待店主核对','申请已提交。可以切换微信，回来后按提示重新检测。','撤回申请','cancel'],
    ready:screen.stale
      ? ['请重新检测','上次信号已过期。请靠近门把手重新检测，无需再次申请。','重新检测','recheck']
      : ['可以进店了','门口信号检测通过。请确认门边安全后再点击。','确认进店','confirm'],
    done:['模拟进店成功','本次验证已使用。再次扫码体验老客进店。','再次扫码','retry'],
    retry:['未通过检测',screen.message,'重新检测','retry'],
    cancelled:['申请已撤回','如需进店，请重新检测。','重新检测','retry'],
    refused:['申请未通过','请向店主核对后再申请。','重新检测','retry'],
    paused:['自助进店已暂停','请联系店主。恢复后需重新验证。','重新检测','retry'],
    blocked:['暂时无法进店','请联系店主核对。','重新检测','retry'],
    expired:['本次验证已失效','请重新验证门口信号。','重新检测','retry'],
    limited:['请稍后再试',screen.cause==='personal'?'5 分钟内已进店 6 次，请等倒计时结束。':'刚有其他顾客进店，请稍候。','重新检测','retry'],
    invalid:['入口无效','请扫描本店的顾客进店码。']
  };
  const [title, hint, label='', action=''] = options[screen.stage] || options.invalid;
  return {title, hint, label, action};
}

// Shared by the local preview and the isolated mini-program page harness.
// The page only receives the current visitor's capabilities.
function createSelfPage({guest, scan, render}) {
  let view = {stage:'idle'}, generation = 0, cancel = null;
  function stopScan() {
    generation++;
    const stop = cancel;
    cancel = null;
    if (stop) stop();
  }
  function show(next) {
    const {target, ...screen} = next;
    const epoch = ++generation;
    view = screen;
    render({...screen, ...describeEntry(screen)});
    if (screen.stage !== 'scan') return;
    const finish = result => {
      if (generation !== epoch) return;
      cancel = null;
      const ok = !result.error && Number.isFinite(result.median) && result.median >= -80 && result.median < 0;
      const response = guest.act('observe', screen.number, ok);
      if (response.stage === 'retry') {
        response.message = /MAC|目标/.test(result.error || '')
          ? '未识别到唯一的门口信号，请靠近门把手重试，或联系店主。'
          : result.error || '信号偏弱，请靠近门把手再试。';
      }
      show(response);
    };
    const stop = scan(target, finish);
    if (generation === epoch) cancel = stop;
  }
  function leave() {
    stopScan();
    if (['scan','ready','contact'].includes(view.stage)) guest.act('cancel', view.number);
    show({stage:'idle'});
  }
  function enter(route) {
    if (view.stage !== 'idle') leave();
    show(guest.enter(route));
  }
  function refresh() {
    if (!['scan','waiting','ready','contact'].includes(view.stage)) return;
    const next = guest.act('status', view.number);
    if (view.stage === 'waiting' && next.stale) {
      show(guest.act('recheck', next.number));
    } else if (next.stage !== view.stage || next.stale !== view.stale) {
      stopScan();
      show(next);
    }
  }
  function tap(action, number) {
    const expected = {contact:'apply', waiting:'cancel', ready:view.stale?'recheck':'confirm'}[view.stage];
    if (!expected || expected !== action || number !== view.number) return;
    show(guest.act(action, number));
  }
  return {enter, leave, refresh, tap};
}

// No connection or raw readings leave the scanner. Fixtures supply the wx API.
function createSelfMiniPage(guest, wxApi) {
  const {scanForEntry} = require('./guest_ble_probe/mini/scanner');
  const {parseTarget} = require('./guest_ble_probe/mini/samples');
  return {
    data: {screen:{stage:'idle'}},
    onLoad(query) {
      this.route = query?.door;
      this.client = createSelfPage({
        guest, render: screen => { this.setData({screen}); this.updateClock(); },
        scan: (value, done) => {
          const target = parseTarget(value);
          if (!target) return done({error:'入口暂不可用，请联系店主。'});
          return scanForEntry(wxApi, target, done);
        }
      });
    },
    onShow() {
      if (this.timer) return;
      this.client.enter(this.route);
      this.timer = setInterval(() => {this.client.refresh();this.updateClock();}, 1000);
    },
    updateClock() {
      const {stage,until}=this.data.screen;
      const seconds=until ? Math.max(0,Math.ceil((until-Date.now())/1000)) : 0;
      this.setData({seconds:stage==='scan'?0:seconds});
    },
    onHide() {
      clearInterval(this.timer);
      this.timer = null;
      this.client.leave();
    },
    onUnload() { this.onHide(); },
    onAction(event) {
      const {action, number} = event.currentTarget.dataset;
      if (action === 'retry') this.client.enter(this.route);
      else this.client.tap(action, Number(number));
    }
  };
}

if (typeof module !== 'undefined') module.exports = {describeEntry, createSelfPage, createSelfMiniPage};
