const request = require("../desk");
const money = cents => (cents / 100).toFixed(2);
Page({
  data:{ready:false, orders:[], selected:"全部", filters:["全部","已收款","待付款","已退款"]},
  async onShow() {
    const visit = this.visit = {};
    this.resetPair();
    this.setData({ready:false, orders:[], total:"", selected:"全部", hint:"正在核对店主身份…"});
    if (getApp().singlePage) {
      this.setData({hint:"请从小程序购物车进入。"});
      return;
    }
    try {
      const result = await request("overview");
      if (visit !== this.visit) return;
      if (!result?.demo || !Array.isArray(result.orders)) {
        this.setData({hint:"仅限店主使用，请返回购物车。"});
        return;
      }
      const paid = result.orders.filter(row=>row.status==="已收款");
      this.setData({ready:true, total:money(paid.reduce((n,r)=>n+r.total,0)),
        orders:result.orders.map(row=>({...row,amount:money(row.total)}))});
      if (result.pairing===true) {
        this.setData({pairing:true});
        await this.checkPair();
      }
    } catch {
      if (visit===this.visit) this.setData({hint:"未能核对身份，请返回购物车重试。"});
    }
  },
  resetPair() {
    clearTimeout(this.expiry);
    this.setData({pairing:false,pending:null,busy:false,notice:""});
  },
  async checkPair() {
    const visit=this.visit;
    if (!visit || !this.data.pairing || this.data.busy) return;
    this.setData({busy:true,notice:"正在检查…",pending:null});
    try {
      const reply=await request("pending");
      if (visit!==this.visit) return;
      if (reply?.denied) {
        this.onHide();
        return this.setData({hint:"登录验收已失效，请返回购物车。"});
      }
      const pending=reply?.pending;
      if (!pending) return this.setData({busy:false,notice:"暂无电脑登录申请"});
      this.setData({pending,busy:false,notice:"请核对电脑上的数字"});
      this.expiry=setTimeout(()=>{
        if (visit===this.visit) this.setData({pending:null,notice:"申请已过期，请在电脑上重新申请。"});
      },pending.ms);
    } catch {
      if (visit===this.visit) this.setData({busy:false,notice:"检查失败，请重试。"});
    }
  },
  async decide(e) {
    const visit=this.visit, choice=e.currentTarget.dataset.choice;
    const {busy,pending}=this.data;
    if (!visit || busy || !pending || !["approve","reject"].includes(choice)) return;
    clearTimeout(this.expiry);
    this.setData({busy:true,pending:null,notice:"正在提交…"});
    let notice="未确认结果，请查看电脑上的登录状态。";
    try {
      const reply=await request("decide",{requestId:pending.requestId,choice});
      if (reply?.accepted===true) notice=choice==="approve"?"已允许，请回到电脑查看。":"已拒绝本次登录。";
      else notice="申请已失效，请在电脑上重新申请。";
    } catch {}
    if (visit===this.visit) this.setData({busy:false,notice});
  },
  onHide() {
    this.resetPair();
    this.visit = null;
    this.setData({ready:false,orders:[],total:"",hint:""});
  },
  onUnload() { this.onHide(); },
  filter(e) { this.setData({selected:e.currentTarget.dataset.status}); },
  back() { wx.switchTab({url:"/pages/cart"}); }
});
