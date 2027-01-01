'use strict';

const noSendReasons = {
  clock:'现场电脑与云端时间未对齐',
  timeout:'开锁请求已超时', precheck:'门锁或网关核验未通过',
  changed:'本次授权或测试状态已变化', read:'未能复核最新授权状态', guard:'现场安全检查未通过'
};
function noSendReason(code) {
  return Object.hasOwn(noSendReasons,code) ? noSendReasons[code] : noSendReasons.guard;
}

// No names, tokens, addresses, QR codes or visitor-supplied text in notifications.
function guestNotice(event) {
  const labels = {
    request: '申请进店，请在店主端核对本人', approve: '已获授权，尚未开门',
    refuse: '本次申请已拒绝', revoke: '已撤销授权', block: '已加入黑名单',
    unblock: '已移出黑名单，需重新授权', pause: '顾客自助入口已紧急停用',
    resume: '顾客自助入口已恢复，须重新验证', simulated: '模拟开门成功，未操作门锁',
    limited: '5 分钟内已模拟进店 6 次，已限制继续操作',
    failed: '门锁接口返回失败，请核查现场，未自动重试',
    not_sent: noSendReason(event?.reason) + '，未发送开锁指令，未重试',
    unlocked: '设备回执：已解锁，请留意店内情况', uncertain: '未确认解锁结果，请立即核查，勿重复操作'
  };
  if (typeof event?.kind !== 'string' || !Object.hasOwn(labels, event.kind) ||
      !Number.isSafeInteger(event.time) || event.time < 0 || event.time >= 8640000000000000 ||
      !Number.isSafeInteger(event.revision) || event.revision < 1 ||
      (['pause','resume'].includes(event.kind) ? event.id !== null :
        typeof event.id !== 'string' || !/^g[0-9]{1,8}$/.test(event.id))) {
    throw new Error('无效门禁事件');
  }
  const when = new Date(event.time).toLocaleString('zh-CN', {
    timeZone: 'Asia/Shanghai', hour12: false
  });
  const who = event.id ? '顾客 ' + event.id.slice(1) + ' · ' : '';
  return '宠速星 · 顾客门禁\n' + who + labels[event.kind] + '\n' + when + ' · 事件 ' + event.revision;
}

if (typeof module !== 'undefined') module.exports = { guestNotice, noSendReason };
