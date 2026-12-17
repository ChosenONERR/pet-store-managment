// Isolated DevTools-only page. Never copied to the customer mini program.
const { appid, env, run, port, expires, mode } = require("./check");
Page({
  data:{status:"正在核对微信开发环境…"},
  async onLoad() {
    const account = wx.getAccountInfoSync().miniProgram;
    const show = status => this.setData({status});
    if (wx.getDeviceInfo().platform !== "devtools" || account.envVersion !== "develop" ||
        account.appId !== appid || Date.now() >= expires) return show("未在指定开发环境内或核验已结束");
    const local = data => new Promise((resolve,reject) => wx.request({
      url:"http://127.0.0.1:"+port+"/check",method:"POST",timeout:5000,
      data:{run,...data},success:r=>r.statusCode===200 ? resolve(r.data) : reject({}),fail:reject
    }));
    try {
      if ((await local({hello:true}))?.run !== run) return show("本机核对已结束");
      const send = async data => {
        await local(data);
        show("本机已收到核对结果，可以关闭这个窗口");
      };
      show("正在核对云端响应…");
      try {
        const source = mode === "--smoke" ? require("./source").selectSource() : null;
        if (!source) wx.cloud.init({env,traceUser:false});
        const call = async action => (await wx.cloud.callFunction({name:"shelfTrial",data:{action}})).result;
        const list = source ? await source.list() : await call("list");
        const check = await call("verify");
        if (mode === "--verify") {
          if (!list?.denied || list.items || !/^[a-f0-9]{64}$/.test(check?.fingerprint))
            return send({error:"identity"});
          return send({member:check.fingerprint});
        }
        if (!check?.unavailable || !list?.simulation || list.items?.length !== 5)
          return send({error:list?.denied ? "denied" : "catalog"});
        const next = await source.list({offset:list.nextOffset});
        if (list.nextOffset !== 5 || next.nextOffset !== null || next.items.length !== 3 ||
            next.revision !== list.revision || new Set([...list.items,...next.items].map(p=>p.id)).size !== 8)
          return send({error:"catalog"});
        const a = (await source.list({q:"KW9001"})).items[0];
        const b = (await source.list({q:"9005"})).items[0];
        const item = await source.detail(a.id);
        return send({revision:list.revision,found:[a.shelf,b.shelf,item.variants.length,
          Math.round(100*(a.discountPrice+b.discountPrice))]});
      } catch (err) {
        return send({error:"cloud",code:Number(err.errCode)||-1});
      }
    } catch(e) {
      show(/domain|url|https|合法域名/i.test(e.errMsg || "") ? "微信限制了本机地址" : "本机请求未连通");
    }
  }
});
