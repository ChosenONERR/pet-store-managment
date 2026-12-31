const { scan } = require('./scanner')
const { parseTarget } = require('./samples')

const labels = {
  guest: '第一次来？', recheck: '欢迎回来', cancelled: '已撤回申请',
  scan: '正在听取门口信号', contact: '请联系店主', waiting: '等待店主核对',
  ready: '准备进店', done: '演练完成', refused: '申请未通过',
  expired: '本次验证已过期', paused: '演练入口已停用', blocked: '暂时无法申请',
  denied: '未获得测试权限', error: '本次操作未确认', limited: '请稍后再试'
}
function deniedHint(code) {
  switch (code) {
    case 'ROLE': return '入口不匹配（R1）。请用店主微信进入「店主核对入口」，用测试顾客微信选择「我是顾客」。'
    case 'ACCOUNT': return '当前微信不在双人测试名单内（A1）。请切换到原验收微信后重新扫码。'
    case 'CONTEXT': return '微信身份信息未通过核对（C1）。请退出后重新扫码。'
    case 'ENV': return '演练环境不匹配（E1）。请使用最新预览码。'
    case 'CONFIG': return '演练配置暂不可用（E2）。请反馈此编号。'
    case 'INPUT': return '请求格式不匹配（P1）。请使用最新预览码。'
    case 'SYSTEM': return '演练服务暂不可用（S1）。请反馈此编号。'
    default: return '本次请求未通过（D1）。请返回入口重试。'
  }
}
function countdown(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return (s >= 60 ? Math.floor(s / 60) + ' 分 ' : '') + s % 60 + ' 秒'
}

const eventNames = {
  request:'申请进店', approve:'店主已授权', refuse:'申请未通过', revoke:'授权已撤销',
  block:'加入黑名单', unblock:'移出黑名单', pause:'紧急停用', resume:'恢复演练',
  limited:'达到进店上限', simulated:'模拟进店成功'
}
function historyRows(list, filter) {
  return list.filter(e => filter === 'all' || e.kind === filter).map(e => {
    const stamp = new Date(e.time + 28800000).toISOString()
    return { revision:e.revision, when:stamp.slice(5,10) + '  ' + stamp.slice(11,19),
      label:eventNames[e.kind] || '演练事件', id:e.id || '店主', success:e.kind === 'simulated' }
  })
}

Page({
  data: { stage: 'home', busy: false, hint: '', timer: '', title: '', popup: false,
    id: '', members: [], notices: [], paused: true, configured: false },
  onLoad() {
    this.epoch = 0
    this.session = 0
    this.setData({ store:!!getApp().doorStore, filter:'all', logs:[], today:'暂无', waiting:0 })
  },
  historyFilter(e) {
    const filter = e.currentTarget.dataset.filter
    this.setData({ filter, logs:historyRows(this.history || [],filter) })
  },
  contactOwner() {
    if (this.data.store && this.data.stage === 'guest') this.setData({ showCard:!this.data.showCard })
  },
  shop() {
    if (this.data.store) wx.switchTab({url:'/pages/home'})
  },
  onHide() {
    this.resumeAction = this.version || this.inflight === 'dashboard' ? 'dashboard' :
      ['waiting','ready','contact','scan','recheck','guest','limited'].includes(this.data.stage) ? 'mine' : null
    this.suspend()
  },
  onShow() {
    this.suspended = false
    const action = this.resumeAction
    this.resumeAction = null
    if (action) this.send(action, action === 'mine' && this.ticket ? { ticket:this.ticket } : {})
  },
  onUnload() { this.suspend() },
  suspend() {
    if (this.suspended) return
    this.suspended = true
    this.session++
    this.epoch++
    clearInterval(this.tick)
    clearTimeout(this.poll)
    if (this.stop) this.stop()
    this.stop = null
    // Never withdraw a submitted or in-flight request on a WeChat switch.
    if (this.ticket && ['ready','scan','contact'].includes(this.data.stage) && this.inflight !== 'request') {
      this.call({ action:'cancel', ticket:this.ticket }).catch(() => {})
      this.ticket = null
    }
    this.inflight = null
    this.history = []
    this.setData({ busy:false, popup:false, timer:'', members:[], notices:[], logs:[], waiting:0, today:'暂无' })
  },
  reset() {
    this.suspend()
    this.resumeAction = null
    this.ticket = this.target = this.version = null
    this.setData({ stage: 'home', busy: false, popup: false, title: '', hint: '',
      timer: '', id: '', members: [], notices: [], configured: false, showCard:false, filter:'all' })
  },
  rider() { if (!this.data.busy) this.setData({ stage: 'rider' }) },
  guest() {
    this.setData({ stage:'guest', title:labels.guest })
    return this.send('mine')
  },
  owner() { this.send('dashboard') },
  targetInput(e) { this.target = parseTarget(e.detail.value) },
  begin() {
    if (!this.target) return this.setData({ hint: '请由测试人员填写完整的蓝牙目标。' })
    this.setData({ configured: true })
    this.send('begin')
  },
  async call(data) {
    const env = getApp().trialEnv
    if (!env || !wx.cloud) throw Error()
    if (!this.bound) {
      wx.cloud.init({ env, traceUser: false })
      this.bound = true
    }
    const { result } = await wx.cloud.callFunction({ name: 'guest_trial', config: { env }, data })
    if (!result || result.rehearsal !== true) throw Error()
    return result
  },
  next(e) { this.send(e.currentTarget.dataset.action, { ticket: this.ticket }) },
  manage(e) {
    const { action, id, request } = e.currentTarget.dataset
    const version = this.version
    const session = this.session
    const run = () => {
      if (this.session !== session || this.version !== version) return
      const fields = { version }
      if (id) fields.id = id
      if (request) fields.request = request
      this.send(action, fields)
    }
    if (action === 'pause') return run()
    const names = { approve:'确认已核对本人并授权', refuse:'拒绝本次申请',
      revoke:'撤销授权', block:'加入黑名单', unblock:'移出黑名单', resume:'开启演练' }
    wx.showModal({ title: names[action] + '？',
      content: (id ? '访客 ' + id + ' · ' : '') + '仅影响本次隔离演练，不会操作门锁。',
      success: res => { if (res.confirm) run() } })
  },
  scheduleOwner() {
    clearTimeout(this.poll)
    this.poll = setTimeout(() => this.send('dashboard', {}, true), 3000)
  },
  async send(action, fields = {}, background = false) {
    if (this.data.busy) return
    clearTimeout(this.poll)
    // A manual operation supersedes an in-flight read, never the reverse.
    const epoch = ++this.epoch
    this.inflight = action
    if (!background) this.setData({ busy: true, hint: '' })
    try {
      let result = await this.call({ action, ...fields })
      if (epoch !== this.epoch) return
      const stale = result.stage === 'stale'
      if (stale) result = await this.call({ action: 'dashboard' })
      if (epoch !== this.epoch) return
      this.inflight = null
      this.setData({ busy: false })
      if (result.stage === 'owner') {
        this.version = result.version
        this.history = result.history || []
        const today = result.daily ? (result.daily.partial ? '≥ ' : '') + result.daily.count + ' 次' : '暂无'
        const waiting = result.members.filter(m => m.waiting).length
        this.setData({ stage: 'owner', members: result.members, notices: result.notices,
          logs:historyRows(this.history,this.data.filter), hasHistory:!!result.history, today, waiting,
          paused: result.paused, hint: stale ? '列表已更新，请重新核对。' : '' })
        this.scheduleOwner()
      } else this.show(result)
    } catch {
      if (epoch !== this.epoch) return
      this.inflight = null
      clearTimeout(this.poll)
      clearInterval(this.tick)
      this.history = []
      this.setData({ busy: false, stage: this.version ? 'owner' : 'error', members:[], logs:[],
        notices:[], waiting:0, today:'暂无',
        title: labels.error, timer: '', hint: !getApp().trialEnv ? '尚未绑定隔离测试环境。' :
          this.version ? '操作未确认，请刷新核对。' : '未确认结果，请联系店主核对。' })
      if (this.version) this.scheduleOwner()
    }
  },
  show(result) {
    clearInterval(this.tick)
    clearTimeout(this.poll)
    const epoch = this.epoch
    const stage = result.stage
    this.ticket = result.ticket
    const hint = stage === 'done' ? '模拟进店成功，门锁没有动作。' :
      stage === 'limited'
      ? result.cause === 'personal' ? '你在 5 分钟内已模拟进店 6 次。' : '刚有其他顾客模拟进店，请稍候。'
      : stage === 'scan' ? '请在门把手旁保持 8 秒。' :
        stage === 'denied' ? deniedHint(result.code) : stage === 'blocked' ? '请联系店主核对。' : ''
    this.setData({ stage, title: labels[stage], hint, configured:!!this.target, popup: stage === 'limited',
      timer: '', id: result.id || '' })
    if (stage === 'scan') {
      this.stop = scan(wx, this.target, r => {
        if (this.epoch !== epoch) return
        this.stop = null
        if (r.error || !(r.median >= -80)) {
          this.call({ action: 'cancel', ticket: this.ticket }).catch(() => {})
          this.ticket = null
          this.setData({ stage: 'retry', title: '请重新检测', configured:false,
            hint: r.error ? '未取得稳定信号，请检查蓝牙权限和测试目标。' : '信号偏弱，请靠近门把手。' })
          return
        }
        this.send('observe', { ticket: this.ticket, observed: true })
      })
      return
    }
    if (result.remaining > 0) {
      const end = Date.now() + result.remaining
      const update = () => {
        const ms = end - Date.now()
        if (ms <= 0) {
          clearInterval(this.tick)
          clearTimeout(this.poll)
          if (stage === 'waiting') {
            if (!this.data.busy) this.send('mine', { ticket:this.ticket })
            return
          }
          this.setData({ stage: 'retry', popup: false, timer: '', hint: '',
            title: stage === 'limited' ? '可以重新检测了' : labels.expired })
        } else if (this.data.timer !== countdown(ms)) this.setData({ timer: countdown(ms) })
      }
      this.tick = setInterval(update, 250)
      update()
    }
    if (stage === 'waiting') this.poll = setTimeout(() => this.send('status', { ticket: this.ticket }), 2500)
  },
  dismiss() { this.setData({ popup: false }) }
})
