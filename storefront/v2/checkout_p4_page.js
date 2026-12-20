const sample=require("./sample");
const unit=require("./checkout_unit");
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
const picker={
  search(e){
    const query=e?e.detail.value:this.data.query;
    const choices=[];
    let offset=0;
    do{
      const page=sample.list({q:query,offset});
      for(const p of page.items){
        const amount=p.discountPrice??p.originalPrice;
        choices.push({id:p.id,name:p.name,spec:p.spec,code:p.code,qty:this.selected.get(p.id)||0,
          minimum:p.minimum||1,limit:p.inStock&&!p.shortStock&&amount?p.quantity:0,detail:!p.inStock?"缺货":amount?price(Math.round(amount*100))+"/"+unit(p):"待核价"});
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
    if(this.data.busy)return;
    this.draftKey="";
    const {id,by}=e.currentTarget.dataset;
    const item=this.data.choices.find(c=>c.id===id);
    if(!item)return;
    const qty=Number(by)>0?Math.max(item.minimum,item.qty+1):item.qty<=item.minimum?0:item.qty-1;
    if(qty<0||qty>item.limit)return;
    if(qty)this.selected.set(id,qty);
    else this.selected.delete(id);
    this.search();
  },
};
module.exports={picker,remaining,status,receipt};
