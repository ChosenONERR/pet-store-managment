const { collect, duration } = require('./samples')
let generation = 0

function describe(e) {
  if (e && (e.errCode === 10001 || e.errCode === 10009)) return '请确认手机蓝牙已打开，并允许微信使用蓝牙。'
  if (e && /auth|permission/i.test(e.errMsg || '')) return '请先允许微信及小程序使用蓝牙，再重新采样。'
  return '无法开始扫描，请检查系统权限或重新进入采样页。'
}

// One foreground session in a standalone diagnostic. Never connect to a device.
function scan(wx, target, done, clock = { now: Date.now, setTimeout, clearTimeout }, adaptive = false) {
  const session = ++generation
  const openedAt = clock.now()
  let samples, started, watchdog
  let closed = false
  let listening = false
  let discovering = false
  let opened = false
  const found = event => {
    if (closed || !samples || !event) return
    const now = clock.now()
    samples.receive(event.devices, now)
    if (adaptive) {
      const result = samples.stable(now)
      if (result) finish(result)
    }
  }
  const fail = e => {
    if (!adaptive) return finish({ error: describe(e) })
    const phase = opened ? '启动蓝牙扫描失败' : '打开蓝牙失败'
    const code = [e && e.errCode, e && e.errno].find(n => Number.isInteger(n) && Math.abs(n) <= 9999999)
    const hint = /privacy|隐私/i.test(e && e.errMsg)
      ? '请检查小程序隐私授权。'
      : /location|gps|定位/i.test(e && e.errMsg)
        ? '请检查手机定位开关和微信定位权限。'
        : describe(e)
    finish({ error: phase + (code == null ? '' : '（' + code + '）') + '。' + hint })
  }
  function finish(result) {
    if (closed) return
    closed = true
    clock.clearTimeout(watchdog)
    if (listening) wx.offBluetoothDeviceFound(found)
    if (opened) {
      if (discovering) wx.stopBluetoothDevicesDiscovery({})
      wx.closeBluetoothAdapter({})
    }
    if (adaptive && started !== undefined) {
      result.timing = { setupMs: started - openedAt, sampleMs: clock.now() - started }
    }
    done(result)
  }
  function ready() {
    if (closed) {
      if (session === generation) wx.closeBluetoothAdapter({})
      return
    }
    opened = true
    wx.onBluetoothDeviceFound(found)
    listening = true
    discovering = true
    wx.startBluetoothDevicesDiscovery({
      allowDuplicatesKey: true,
      interval: 0,
      success() {
        if (closed) {
          if (session === generation) wx.stopBluetoothDevicesDiscovery({})
          return
        }
        started = clock.now()
        samples = collect(target, started)
        clock.clearTimeout(watchdog)
        watchdog = clock.setTimeout(() => {
          const elapsed = clock.now() - started
          finish(elapsed < duration || elapsed > duration + 1000
            ? { error: '本轮计时中断，请重新采样。' } : samples.summary())
        }, duration)
      },
      fail
    })
  }
  watchdog = clock.setTimeout(() => finish({ error: '等待蓝牙超时，请检查权限后重试。' }), 20000)
  wx.openBluetoothAdapter({ success: ready, fail })
  return () => finish({ error: '本轮已取消，未计入结果。' })
}
function scanForEntry(wx, target, done, clock) {
  return scan(wx, target, done, clock, true)
}
module.exports = { scan, scanForEntry }
