const {seller,buyer}=require("../demo_wallet");
const sample=require("../sample");
const unit=require("../checkout_unit");
const price=n=>"¥"+(n/100).toFixed(2);
const status={pending:"待模拟付款",paid:"模拟已付",cancelled:"已取消",expired:"已过期",changed:"核价变化，已关闭"};
function receipt(bill){
  return {
    items:bill.lines.map(l=>({id:l.id,name:l.name,spec:l.spec,code:l.code,
      detail:price(l.price)+" × "+l.qty+l.unit,amount:price(l.price*l.qty)})),
    original:price(bill.original),offer:price(bill.original-bill.subtotal),
    discounts:bill.discounts.map(d=>({id:d.id,title:d.label,amount:price(d.saved)})),
    due:price(bill.due)
  };
}
const remaining=until=>Math.max(0,Math.ceil((until-Date.now())/60000));
Page({
  data:{owner:false,query:"",choices:[],picked:0,links:[],orders:[],review:null,message:""},
  onLoad(options){
    this.selected=new Map();
    this.setData({owner:options.mode==="pick"});
    if(this.data.owner)this.search();
    if(options.mode==="cart")this.review();
  },
  onShow(){
    this.refresh();
    this.timer=setInterval(()=>this.refresh(),15000);
  },
  onHide(){clearInterval(this.timer);},
  onUnload(){this.onHide();},
  refresh(){
    const {orders,links}=(this.data.owner?seller:buyer)({action:"history"});
    const patch={
      orders:orders.map(o=>({id:o.id,assisted:o.assisted,receipt:receipt(o.bill),status:status[o.status],
        pending:o.status==="pending",minutes:remaining(o.until)})),
      links:links.map(l=>({link:l.link,minutes:remaining(l.until),confirmed:l.confirmed,
        phrases:l.phrases,description:l.goods.lines.map(r=>r.name+" "+r.spec+" × "+r.qty+r.unit).join("、")}))
    };
    if(this.data.review&&Date.now()>=this.data.review.until){
      patch.review=null;
      patch.message="结算单已过期，请重新选货";
    }
    this.setData(patch);
  },
  search(e){
    const query=e?e.detail.value:this.data.query;
    const choices=[];
    let offset=0;
    do{
      const page=sample.list({q:query,offset});
      for(const p of page.items){
        const amount=p.discountPrice??p.originalPrice;
        choices.push({id:p.id,name:p.name,spec:p.spec,code:p.code,qty:this.selected.get(p.id)||0,
          limit:p.inStock&&amount?p.quantity:0,detail:!p.inStock?"缺货":amount?price(Math.round(amount*100))+"/"+unit(p):"待核价"});
      }
      offset=page.nextOffset;
    }while(offset!==null);
    const picked=[...this.selected.values()].reduce((n,q)=>n+q,0);
    const selectedText=[...this.selected].map(([id,qty])=>{
      const p=sample.find(id);
      return p.name+" "+p.spec+" × "+qty;
    }).join("、");
    this.setData({query,choices,picked,selectedText});
  },
  change(e){
    const {id,by}=e.currentTarget.dataset;
    const item=this.data.choices.find(c=>c.id===id);
    if(!item)return;
    const qty=item.qty+Number(by);
    if(qty<0||qty>item.limit)return;
    if(qty)this.selected.set(id,qty);
    else this.selected.delete(id);
    this.search();
  },
  invite(){
    try{
      seller({action:"invite",lines:[...this.selected].map(([id,qty])=>({id,qty}))});
      this.selected.clear();
      this.search({detail:{value:""}});
      this.setData({message:"清单已生成。点击下方模拟转发，演练顾客接单。"});
      this.refresh();
    }catch(e){this.setData({message:e.message});}
  },
  request(e){
    const link=e.currentTarget.dataset.link;
    try{
      const {phrase}=buyer({action:"request",link});
      this.refresh();
      wx.showModal({title:"模拟顾客申请接单",content:"顾客在原微信对话告诉你："+phrase+"。核对后，在清单下选择相同短语。",showCancel:false});
    }catch(err){this.setData({message:err.message});}
  },
  confirm(e){
    const {link,phrase}=e.currentTarget.dataset;
    wx.showModal({title:"确认交给这位顾客？",content:"请核对原微信对话中的短语："+phrase,confirmText:"一致",success:r=>{
      if(!r.confirm)return;
      try{
        seller({action:"confirm",link,phrase});
        this.setData({message:"已确认顾客，可模拟顾客查看结算单。"});
        this.refresh();
      }catch(err){this.setData({message:err.message});}
    }});
  },
  customer(){
    wx.navigateTo({url:"/pages/orders"});
  },
  review(e){
    const link=e?.currentTarget.dataset.link;
    try{
      const app=getApp();
      const lines=link?undefined:Object.entries(app.lines).filter(([id])=>!app.unchecked.has(id)).map(([id,qty])=>({id,qty}));
      const p=buyer({action:"preview",link,lines});
      this.setData({review:{key:p.key,receipt:receipt(p.bill),until:p.until},message:""});
    }catch(err){this.setData({review:null,message:err.message});}
  },
  submit(){
    if(!this.data.review)return;
    try{
      buyer({action:"submit",key:this.data.review.key});
      this.setData({review:null,message:"已生成模拟订单，未收款。"});
    }catch(err){this.setData({review:null,message:err.message});}
    this.refresh();
  },
  decide(e){
    const {action,id,link}=e.currentTarget.dataset;
    const paying=action==="simulate";
    wx.showModal({title:paying?"确认模拟付款？":"确认取消这张单？",
      content:paying?"仅演练订单状态，不会扣款。":"取消后清单失效，已占用的模拟券将释放。",
      confirmText:paying?"模拟付款":"确认取消",success:r=>{
        if(!r.confirm)return;
        try{
          const result=(this.data.owner?seller:buyer)({action,id,link});
          this.setData({message:result.closed?"清单已撤回":status[result.status]});
        }catch(err){this.setData({message:err.message});}
        this.refresh();
      }});
  }
});
