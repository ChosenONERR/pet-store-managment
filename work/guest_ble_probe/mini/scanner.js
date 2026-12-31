const { collect, duration } = require('./samples')
let generation = 0

function describe(e) {
  if (e && (e.errCode === 10001 || e.errCode === 10009)) return '请确认手机蓝牙已打开，并允许微信使用蓝牙。'
  if (e && /auth|permission/i.test(e.errMsg || '')) return '请先允许微信及小程序使用蓝牙，再重新采样。'
  return '无法开始扫描，请检查系统权限或重新进入采样页。'
}

// One foreground session in a standalone diagnostic. Never connect to a device.
function scan(wx, target, done, clock = { now: Date.now, setTimeout, clearTimeout }) {
  const session = ++generation
  let samples, started, watchdog
  let closed = false
  let listening = false
  let discovering = false
  let opened = false
  const found = event => {
    if (closed || !samples || !event) return
    samples.receive(event.devices, clock.now())
  }
  const fail = e => finish({ error: describe(e) })
  function finish(result) {
    if (closed) return
    closed = true
    clock.clearTimeout(watchdog)
    if (listening) wx.offBluetoothDeviceFound(found)
    if (opened) {
      if (discovering) wx.stopBluetoothDevicesDiscovery({})
      wx.closeBluetoothAdapter({})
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
module.exports = { scan }
