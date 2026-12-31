const { parseTarget, compare, rounds } = require('./samples')
const { scan } = require('./scanner')

Page({
  data: {
    spot: 'door', busy: false, configured: false, door: [], far: [],
    status: '先在通通锁 App 的「基本信息」找到目标。', report: compare([], [])
  },
  input(e) {
    this.target = parseTarget(e.detail.value)
  },
  confirm() {
    if (this.data.busy || this.data.configured) return
    if (!this.target) {
      this.setData({ status: '请填写完整锁编号或锁的蓝牙 MAC，不是网关信息、门锁密码或数字 ID。' })
      return
    }
    this.setData({ configured: true, status: '目标已设置。保持手机朝向和握姿一致。' })
  },
  select(e) {
    if (!this.data.busy) this.setData({ spot: e.currentTarget.dataset.spot })
  },
  start() {
    const { spot, busy, configured } = this.data
    if (busy || !configured || !this.target || this.data[spot].length >= rounds) return
    this.setData({ busy: true, status: '请保持微信在前台，允许蓝牙后静候 8 秒。' })
    this.cancel = scan(wx, this.target, result => {
      if (result.error) {
        this.setData({ busy: false, status: result.error })
        return
      }
      const groups = { door: this.data.door, far: this.data.far }
      groups[spot] = groups[spot].concat(result)
      const next = spot === 'door' ? 'far' : 'door'
      const change = groups[spot].length === rounds && groups[next].length < rounds
      this.setData({
        ...groups, busy: false, spot: change ? next : spot,
        status: change ? '此处已测完，请移步另一处。' : '本轮有效，共 ' + result.count + ' 个样本。',
        report: compare(groups.door, groups.far)
      })
    })
  },
  stop() {
    if (this.cancel) this.cancel()
    this.cancel = null
  },
  reset() {
    this.stop()
    this.target = null
    this.setData({ configured: false, spot: 'door', door: [], far: [],
      report: compare([], []), status: '已清空，请重新输入目标。' })
  },
  onHide() { this.stop() },
  onUnload() {
    this.stop()
    this.target = null
  }
})
