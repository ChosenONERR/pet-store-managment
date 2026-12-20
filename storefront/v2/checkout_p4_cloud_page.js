// The build shares the offline receipt formatter and product picker, not the local actors.
const call=require("../desk");
Page({
  data:{owner:false,query:"",choices:[],picked:0,links:[],orders:[],review:null,message:"",incoming:"",phrase:"",busy:false},
  onLoad(options){
    this.selected=new Map();
    this.mode=options.mode;
    this.invitation=/^[a-f0-9]{32}$/.test(options.link||"")?options.link:"";
  },
  onShow(){
    const visit=this.visit={};
    this.start(visit);
  },
  async start(visit){
    try{
      const access=await call("access");
      if(visit!==this.visit)return;
      if(!access.owner&&!access.customer){
        this.setData({blocked:true,message:"当前微信未通过验收登记。"});
        return;
      }
      this.setData({owner:access.owner,blocked:false,message:""});
      if(access.owner)this.search();
      if(!access.owner&&this.mode==="cart"){
        this.mode="";
        await this.review();
      }
      if(visit!==this.visit)return;
      await this.refresh();
      if(visit===this.visit)this.timer=setInterval(()=>this.refresh(),12000);
    }catch(e){if(visit===this.visit)this.setData({message:e.message,blocked:true});}
  },
  onHide(){clearInterval(this.timer);this.visit=null;this.seq++;},
  onUnload(){this.onHide();},
  register(){wx.navigateTo({url:"/pages/access"});},
  async refresh(){
    if(!this.visit||this.data.busy)return;
    const seq=this.seq=(this.seq||0)+1;
    try{
      const {orders,links,incoming}=await call("history");
      if(seq!==this.seq||!this.visit)return;
      const link=incoming||this.invitation||"";
      const matched=links.some(l=>l.link===link);
      if(matched)this.invitation="";
      const patch={orders:orders.map(o=>({id:o.id,assisted:o.assisted,receipt:receipt(o.bill),status:status[o.status],
        pending:o.status==="pending",minutes:remaining(o.until)})),
        links:links.map(l=>({link:l.link,minutes:remaining(l.until),confirmed:l.confirmed,
          phrases:l.phrases,description:l.goods.lines.map(r=>r.name+" "+r.spec+" × "+r.qty+r.unit).join("、")})),
        incoming:this.data.owner||matched?"":link};
      if(patch.incoming!==this.data.incoming)patch.phrase="";
      if(matched)this.setData({message:"已确认，请核对商品和优惠。"});
      if(this.data.review&&Date.now()>=this.data.review.until){
        patch.review=null;patch.message="结算单已过期，请重新选货";
      }
      this.setData(patch);
    }catch(e){if(this.visit&&seq===this.seq)this.setData({message:e.message});}
  },
  async act(action,params,success){
    if(this.data.busy)return;
    this.seq=(this.seq||0)+1;
    this.setData({busy:true,message:""});
    try{success(await call(action,params));}
    catch(e){this.setData({message:e.message});}
    finally{this.setData({busy:false});await this.refresh();}
  },
  // PRODUCT_PICKER
  invite(){
    const lines=[...this.selected].map(([id,qty])=>({id,qty}));
    if(!lines.length)return;
    this.draftKey=this.draftKey||Date.now().toString(36);
    this.act("invite",{lines,request:this.draftKey},()=>{
      this.selected.clear();this.draftKey="";
      this.search({detail:{value:""}});
      this.setData({message:"代选单已生成，请发给已登记顾客。"});
      wx.pageScrollTo({scrollTop:0});
    });
  },
  onShareAppMessage(e){
    const link=e.target?.dataset.link;
    if(!this.data.owner||!link)return {title:"到店选购",path:"/pages/home"};
    return {title:"店主邀请你核对模拟结算单",path:"/pages/orders?link="+link,imageUrl:"/share_friends.jpg"};
  },
  send(e){
    this.act("send",{link:e.currentTarget.dataset.link},()=>this.setData({message:"请顾客打开购物车 → 我的订单，申请接单。"}));
  },
  request(){
    const link=this.data.incoming;
    this.act("request",{link},r=>{this.invitation=link;this.setData({phrase:r.phrase});});
  },
  confirm(e){
    const {link,phrase}=e.currentTarget.dataset;
    wx.showModal({title:"确认交给这位顾客？",content:"请核对原微信对话中的接单短语："+phrase,confirmText:"一致",
      success:r=>{if(r.confirm)this.act("confirm",{link,phrase},()=>this.setData({message:"已确认，顾客可以查看清单。"}));}});
  },
  review(e){
    const link=e?.currentTarget.dataset.link,app=getApp();
    const lines=link?undefined:Object.entries(app.lines).filter(([id])=>!app.unchecked.has(id)).map(([id,qty])=>({id,qty}));
    return this.act("preview",link?{link}:{lines},r=>{
      this.setData({review:{key:r.key,receipt:receipt(r.bill),until:r.until}});
    });
  },
  submit(){
    if(!this.data.review)return;
    this.act("submit",{key:this.data.review.key},r=>this.setData({review:null,message:status[r.status]}));
  },
  decide(e){
    const {action,id,link}=e.currentTarget.dataset;
    const paying=action==="simulate";
    wx.showModal({title:paying?"确认模拟付款？":"确认取消这张单？",
      content:paying?"只改变测试订单状态，不扣款。":"取消后清单失效，释放占用的模拟券。",
      confirmText:paying?"模拟付款":"确认取消",success:r=>{
        if(r.confirm)this.act(action,link?{link}:{id},v=>this.setData({message:v.closed?"清单已撤回":status[v.status]}));
      }});
  }
});
