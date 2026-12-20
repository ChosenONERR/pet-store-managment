const wallet=require("../demo_wallet");
Page({
  data:{mine:false,rows:[],count:0},
  onLoad(query){this.setData({mine:query.tab==="mine"});},
  async onShow(){
    try{
      if(wallet.refresh)await wallet.refresh();
      this.reload();
    }catch{wx.showToast({title:"加载失败",icon:"none"});}
  },
  reload(){
    const all=wallet.list();
    const rows=all.filter(c=>this.data.mine?c.count:c.available);
    this.setData({rows,count:wallet.badge(all)});
  },
  switchTab(e){
    this.setData({mine:e.currentTarget.dataset.tab==="mine"});
    this.reload();
  },
  async claim(e){
    try {
      const title=await wallet.take(Number(e.currentTarget.dataset.id));
      wx.showToast({title,icon:"none"});
      this.onShow();
    }catch{wx.showToast({title:"保存失败，请重试",icon:"none"});}
  }
});
