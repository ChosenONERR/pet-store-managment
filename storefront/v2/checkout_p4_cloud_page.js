const call=require("../order_call");
const {picker,remaining,status,receipt}=require("../order_view");
Page({
  ...picker,
  data:{owner:false,query:"",choices:[],picked:0,links:[],orders:[],message:"",busy:false},
  onLoad(options){
    this.selected=new Map();
    this.pick=options.mode==="pick";
  },
  onShow(){
    const visit=this.visit={};
    this.start(visit);
  },
  async start(visit){
    try{
      const access=await call("access",{},this.pick);
      if(visit!==this.visit)return;
      if(!access.owner&&!access.customer){
        this.setData({blocked:true,message:"请先在购物车完成本次验收微信登记。"});
        return;
      }
      this.setData({owner:access.owner,blocked:false,message:""});
      if(access.owner)this.search();
      await this.refresh();
      if(visit===this.visit)this.timer=setInterval(()=>this.refresh(),12000);
    }catch(e){if(visit===this.visit)this.setData({message:e.message,blocked:true});}
  },
  onHide(){clearInterval(this.timer);this.visit=null;this.seq++;},
  onUnload(){this.onHide();},
  async refresh(){
    if(!this.visit||this.data.busy)return;
    const seq=this.seq=(this.seq||0)+1;
    try{
      const {orders,links}=await call("history",{},this.data.owner);
      if(seq!==this.seq||!this.visit)return;
      this.setData({
        orders:orders.map(o=>({id:o.id,assisted:o.assisted,receipt:receipt(o.bill),status:status[o.status],
          pending:o.status==="pending",minutes:remaining(o.until)})),
        links:links.map(l=>({link:l.link,code:l.code,minutes:remaining(l.until),claimed:l.claimed,
          description:l.goods.lines.map(r=>r.name+" "+r.spec+" × "+r.qty+r.unit).join("、")}))
      });
    }catch(e){if(this.visit&&seq===this.seq)this.setData({message:e.message});}
  },
  async act(action,params,success){
    if(this.data.busy)return;
    this.seq=(this.seq||0)+1;
    this.setData({busy:true,message:""});
    try{success(await call(action,params,this.data.owner));}
    catch(e){this.setData({message:e.message});}
    finally{this.setData({busy:false});await this.refresh();}
  },
  invite(){
    const lines=[...this.selected].map(([id,qty])=>({id,qty}));
    if(!lines.length)return;
    this.draftKey=this.draftKey||Date.now().toString(36);
    return this.act("invite",{lines,request:this.draftKey},()=>{
      this.selected.clear();this.draftKey="";
      this.search({detail:{value:""}});
      this.setData({message:"选购码已生成，请私下发给顾客。"});
      wx.pageScrollTo({scrollTop:0});
    });
  },
  copyCode(e){
    wx.setClipboardData({data:e.currentTarget.dataset.code});
  },
  decide(e){
    const {action,id,link}=e.currentTarget.dataset;
    const [title,content,confirmText]={
      simulate:["确认模拟付款？","仅改变测试订单状态，不会扣款。","模拟付款"],
      cancel:["确认取消订单？","取消后释放本单占用的模拟券。","取消订单"],
      renew:["重新生成选购码？","旧码立即失效，新码有效期 30 分钟。","重新生成"],
      withdraw:["作废选购码？","作废后不能再用这个码载入商品。","确认作废"]
    }[action];
    wx.showModal({title,content,confirmText,success:r=>{
      if(r.confirm)this.act(action,link?{link}:{id},v=>this.setData({
        message:v.closed?"选购码已作废":v.code?"已生成新码，原码失效":status[v.status]}));
    }});
  }
});
