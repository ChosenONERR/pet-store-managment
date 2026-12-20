const call=require("../desk");
Page({
  data:{ready:false,busy:false,message:"正在核对微信身份…"},
  onShow(){this.refresh();},
  async refresh(){
    if(this.data.busy)return;
    this.setData({busy:true});
    try{
      const r=await call("access");
      this.setData({ready:true,message:"",owner:r.owner,customer:r.customer,closed:r.closed,
        applications:r.applications||[],phrase:r.phrase||""});
    }catch(e){this.setData({message:e.message,ready:false});}
    finally{this.setData({busy:false});}
  },
  register(){
    wx.showModal({title:"申请本次验收",content:"仅登记当前微信的身份摘要，用于本批模拟订单。请把页面显示的短语告诉店主。",confirmText:"申请",success:r=>{
      if(r.confirm)this.change("register");
    }});
  },
  approve(e){
    const phrase=e.currentTarget.dataset.phrase;
    wx.showModal({title:"仅绑定一个验收微信",content:"对方在原微信聊天中告诉你的短语是否为「"+phrase+"」？本批确认后不能换人。",
      confirmText:"确认一致",success:r=>{if(r.confirm)this.change("approve",{phrase});}});
  },
  async change(action,data){
    if(this.data.busy)return;
    this.setData({busy:true});
    try{await call(action,data);}
    catch(e){this.setData({message:e.message,busy:false});return;}
    this.setData({busy:false});
    this.refresh();
  },
  enter(){
    if(this.data.owner)wx.redirectTo({url:"/pages/orders?mode=pick"});
    else wx.switchTab({url:"/pages/home"});
  }
});
