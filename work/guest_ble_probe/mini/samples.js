// Diagnostic statistics only: an advertisement is not proof of proximity or identity.
const duration = 8000
const rounds = 3

function parseTarget(text) {
  const raw = String(text || '').trim().toUpperCase()
  if (/^(?:[0-9A-F]{2}[:-]){5}[0-9A-F]{2}$|^[0-9A-F]{12}$/.test(raw)) {
    const value = raw.replace(/[:-]/g, '')
    if (!/^(0{12}|F{12})$/.test(value)) return { type: 'mac', value }
  }
  // Require the complete lock number; never a short store alias or partial prefix.
  if (/^[A-Z0-9-]{2,16}_[A-Z0-9]{5,16}$/.test(raw)) return { type: 'name', value: raw }
  return null
}

function collect(target, start) {
  const readings = []
  let id = ''
  let mixed = false
  function receive(devices, now) {
    const age = now - start
    if (age < 0 || age >= duration || !Array.isArray(devices)) return
    for (const device of devices) {
      if (!device || typeof device.deviceId !== 'string' || !device.deviceId) continue
      const key = device.deviceId.toUpperCase()
      const matches = target.type === 'mac'
        ? key.replace(/[:-]/g, '') === target.value
        : [device.localName, device.name].some(name =>
          typeof name === 'string' && name.toUpperCase() === target.value)
      if (!matches) continue
      if (target.type === 'name' && target.firstId && target.firstId !== key) mixed = true
      if (target.type === 'name' && !target.firstId) target.firstId = key
      id = key
      const value = device.RSSI
      if (!Number.isInteger(value) || value >= 0 || value < -126) continue
      if (!readings.length || age - readings[readings.length - 1].age >= 300) {
        readings.push({ age, value })
      }
    }
  }

  function summary(elapsed = duration) {
    if (mixed) return { error: '同名设备标识不一致，请清空并改用锁的蓝牙 MAC。' }
    if (!id) return { error: '本轮没识别到目标。请检查蓝牙、目标与手机权限；未识别不等于人不在店。' }
    const n = readings.length
    if (n < 5 || readings[n - 1].age - readings[0].age < 3000 ||
        elapsed - readings[n - 1].age > 2500) {
      return { error: '有效信号太少或有中断，请保持手机位置再测一次。' }
    }
    const r = readings.map(item => item.value).sort((a, b) => a - b)
    return { count: n, low: r[0], high: r[n - 1],
      median: (r[Math.floor((n - 1) / 2)] + r[Math.floor(n / 2)]) / 2 }
  }
  function stable(now) {
    const elapsed = now - start
    if (elapsed < 3000 || elapsed >= duration || !readings.length ||
        readings[readings.length - 1].age !== elapsed) return
    const result = summary(elapsed)
    if (result.error || result.low < -80) return
    // A noisy start must not force eight seconds after a continuous stable run.
    // Keep the full-round signal floor, target identity and median checks.
    let low = 0, high = -Infinity
    for (let i = readings.length - 1; i >= 0; i--) {
      const { age, value } = readings[i]
      if (i + 1 < readings.length && readings[i + 1].age - age > 1200) break
      low = Math.min(low, value)
      high = Math.max(high, value)
      if (high - low > 10) break
      if (readings.length - i >= 5 && elapsed - age >= 3000) return result
    }
  }
  return { receive, summary, stable }
}

function compare(door, far) {
  if (door.length < rounds || far.length < rounds) return '两个位置各测 3 轮。失败的轮次不计入。'
  const weakestDoor = Math.min(...door.map(r => r.low))
  const strongestFar = Math.max(...far.map(r => r.high))
  if (weakestDoor <= strongestFar) return '远处与门口的信号重叠或反向，不能靠强弱区分位置。'
  return '这次两组信号范围分开了。还需换手机、换方向复测，不能据此开门。'
}
if (typeof module !== 'undefined') module.exports = { duration, rounds, parseTarget, collect, compare }
