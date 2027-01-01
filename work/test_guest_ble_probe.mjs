import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import samples from './guest_ble_probe/mini/samples.js'
import scanner from './guest_ble_probe/mini/scanner.js'

const { collect, parseTarget, compare } = samples
const address = 'AB:CD:00:00:00:01'
const device = (RSSI, deviceId = address) => ({ deviceId, RSSI, localName: 'TEST_00001' })

function fixture() {
  let time = 100
  let task, listener = null
  const calls = []
  const clock = {
    now: () => time,
    setTimeout(fn, ms) { task = { fn, at: time + ms }; return fn },
    clearTimeout(fn) { if (task && task.fn === fn) task = null }
  }
  const fake = {
    openBluetoothAdapter(options) { calls.push('open'); fake.open = options },
    onBluetoothDeviceFound(fn) { listener = fn },
    offBluetoothDeviceFound(fn) { assert.equal(fn, listener); listener = null },
    startBluetoothDevicesDiscovery(options) {
      assert.equal(options.allowDuplicatesKey, true)
      calls.push('scan')
      fake.start = options
    },
    stopBluetoothDevicesDiscovery() { calls.push('stop') },
    closeBluetoothAdapter() { calls.push('close') }
  }
  const results = []
  return {
    start: (adaptive=false) => (adaptive?scanner.scanForEntry:scanner.scan)(fake, parseTarget(address), result => results.push(result), clock),
    fake, calls, results,
    listen: () => listener,
    emit(ms, devices) { time = 100 + ms; listener({ devices }) },
    end(delay = 0) { time = task.at + delay; task.fn() }
  }
}

test('试点区分适配器、扫描和采样失败，不显示原始设备信息', () => {
  for (const opened of [false,true]) {
    const f=fixture()
    f.start(true)
    if (opened) f.fake.open.success()
    const step=opened?f.fake.start:f.fake.open
    step.fail({errCode:10001,errMsg:'location PRIVATE_DEVICE'})
    assert.match(f.results[0].error,opened?/启动蓝牙扫描失败/:/打开蓝牙失败/)
    assert.match(f.results[0].error,/10001.*定位/)
    assert.doesNotMatch(f.results[0].error,/PRIVATE_DEVICE/)
  }
  const f=fixture()
  f.start(true)
  f.fake.open.success()
  f.fake.start.success()
  f.end()
  assert.match(f.results[0].error,/没识别到目标/)
})

test('早期波动恢复后连续稳定满 3 秒即可结束，不让第一个读数拖满 8 秒', () => {
  const f=fixture()
  f.start(true)
  f.fake.open.success()
  f.fake.start.success()
  f.emit(0,[device(-78)])
  for (let t=500;t<=3000;t+=500) f.emit(t,[device(-60)])
  assert.equal(f.results.length,0)
  f.emit(3500,[device(-60)])
  assert.equal(f.results.length,1)
  assert.equal(f.results[0].count,8)
  assert.deepEqual(f.results[0].timing,{setupMs:0,sampleMs:3500})
  assert.equal(f.listen(),null)
})

test('试点采样：稳定目标最快 3 秒，波动目标走完整 8 秒，中断不提前通过', () => {
  for (const mode of ['stable','weak','noisy','gap']) {
    const f=fixture()
    f.start(true)
    f.fake.open.success()
    f.fake.start.success()
    const times=mode==='gap'?[0,300,600,900,3000]:[0,750,1500,2250,3000]
    for(const ms of times) {
      assert.equal(f.results.length,0)
      f.emit(ms,[device(mode==='weak'?-85:mode==='noisy'&&ms===750?-79:-60)])
    }
    if(mode==='stable') {
      assert.equal(f.results[0].count,5)
      assert.equal(f.listen(),null)
    } else {
      assert.equal(f.results.length,0)
      if(mode!=='gap') f.emit(7000,[device(-70)])
      f.end()
      assert.equal(!!f.results[0].error,mode==='gap')
    }
  }
})

test('只接受完整目标；只汇总目标的有效、分散、当轮信号', () => {
  for (const bad of ['', '123', 'AB:CD', '000000000000', 'TEST_']) assert.equal(parseTarget(bad), null)
  const f = fixture()
  f.start()
  f.fake.open.success()
  f.emit(0, [device(-1)])
  f.fake.start.success()
  for (let n = 0; n < 8; n++) {
    f.emit(n * 1000, [device(-2,'other'), device(0), device(127), device(-127),
      device(-60 + n), device(-5)])
  }
  const late = f.listen()
  f.end()
  late({ devices: [device(-1)] })
  assert.deepEqual(f.results, [{count:8, low:-60, high:-53, median:-56.5}])
  assert.deepEqual(f.calls, ['open','scan','stop','close'])
  assert.equal(f.listen(), null)
})

test('同一轮和不同轮同名不同设备、缺失、中断、集中突发均不计入', () => {
  const target = parseTarget('test_00001')
  const named = collect(target,0)
  named.receive([device(-50), device(-70,'other')], 50)
  assert.match(named.summary().error, /标识/)
  const second = collect(target, 0)
  second.receive([device(-40,'other')], 1)
  assert.match(second.summary().error, /标识/)
  for (const times of [[], [0,1,2,3,4,5], [0,1000,2000,3000,4000], [-1,8000,9000]]) {
    const s = collect(parseTarget(address), 0)
    for (const ms of times) s.receive([device(-40)],ms)
    assert.ok(s.summary().error)
  }
})

test('拒绝权限、蓝牙关闭、启动失败、超时或计时中断只返回一次且不带原始异常', () => {
  for (const scenario of ['denied','disabled','fail','timeout','late']) {
    const f=fixture()
    const cancel=f.start()
    if (scenario==='timeout') f.end()
    else if (scenario==='denied') f.fake.open.fail({errMsg:'auth deny private'})
    else if (scenario==='disabled') f.fake.open.fail({errCode:10001})
    else {
      f.fake.open.success()
      if (scenario==='fail') f.fake.start.fail({errMsg:'private'})
      else { f.fake.start.success(); f.end(1500) }
    }
    cancel()
    assert.equal(f.listen(),null)
    assert.equal(f.results.length,1)
    assert.ok(f.results[0].error)
    assert.doesNotMatch(f.results[0].error,/private/)
  }
})

test('取消时清理，前一轮迟到的成功回调不停止下一轮', () => {
  for (const stage of ['open','start']) {
    const f=fixture()
    const cancel=f.start()
    if (stage==='start') f.fake.open.success()
    const late=f.fake[stage].success
    cancel()
    const again=f.start()
    f.fake.open.success()
    f.fake.start.success()
    const before=f.calls.slice()
    late()
    assert.deepEqual(f.calls,before)
    again()
    assert.equal(f.results.length,2)
    assert.equal(f.listen(),null)
  }
})

test('样本不全、信号重叠与分开均不产生放行结果', () => {
  const group = high => Array(3).fill({low:high-6,high})
  assert.match(compare([],group(-60)), /各测/)
  assert.match(compare(group(-40),group(-46)), /重叠/)
  assert.match(compare(group(-70),group(-46)), /反向/)
  assert.match(compare(group(-40),group(-80)), /不能据此开门/)
})

test('页面：无目标不扫描、切后台停止、重置后无原始数据', () => {
  const f=fixture()
  let page
  globalThis.Page = spec => {page=spec}
  globalThis.wx = f.fake
  try {
    createRequire(import.meta.url)('./guest_ble_probe/mini/probe.js')
    page.setData = patch => Object.assign(page.data,patch)
    page.start()
    assert.deepEqual(f.calls,[])
    page.input({detail:{value:address}})
    page.confirm()
    page.start()
    page.start()
    f.fake.open.success()
    f.fake.start.success()
    page.onHide()
    assert.deepEqual(f.calls,['open','scan','stop','close'])
    assert.equal(page.data.busy,false)
    assert.equal(JSON.stringify(page.data).includes(address),false)
    page.reset()
    assert.equal(page.target,null)
  } finally {
    delete globalThis.wx
    delete globalThis.Page
  }
})

test('采样包没有联网、连接、写入、存储或设备枚举接口', () => {
  for (const name of ['app','probe','samples','scanner']) {
    const code = readFileSync(new URL('./guest_ble_probe/mini/'+name+'.js',import.meta.url),'utf8')
    const allowed = ['openBluetoothAdapter','onBluetoothDeviceFound','offBluetoothDeviceFound',
      'startBluetoothDevicesDiscovery','stopBluetoothDevicesDiscovery','closeBluetoothAdapter']
    for (const [,api] of code.matchAll(/\bwx\.(\w+)/g)) assert.ok(allowed.includes(api))
    assert.doesNotMatch(code,/console\.|https?:|requirePlugin|wx\[/)
  }
})
