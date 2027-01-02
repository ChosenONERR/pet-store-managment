'use strict';
const {controller}=require('./guest_entry_ops_ui');

// Standalone preview controller. Inject a synthetic host, never a live entry point.
function ownerPage(host,confirm){
  return {
    data:{v:null,feedback:'',search:'',date:'',filterIndex:0},
    onLoad(){
      this.ui=controller({...host,confirm,render:(v,message)=>{
        this.setData({v,feedback:message||'',search:v?.query.search||'',date:v?.query.date||'',
          filterIndex:v?Math.max(0,v.filters.findIndex(f=>f.key===v.query.filter)):0});
      }});
    },
    onShow(){return this.reload()},
    onHide(){this.ui.hide();this.setData({v:null})},
    onUnload(){this.ui.hide()},
    reload(){return this.ui.refresh({page:this.data.v?.page||1})},
    select(e){
      const {tab,filter}=e.currentTarget.dataset;
      return this.ui.refresh({tab,filter:filter||'all'});
    },
    change(e){
      const {action,index}=e.currentTarget.dataset;
      return this.ui.act(action,index);
    },
    type(e){this.setData({search:e.detail.value})},
    search(){
      if(!/^[0-9]{0,8}$/.test(this.data.search))return this.setData({feedback:'请输入访客编号'});
      return this.ui.refresh({search:this.data.search});
    },
    filter(e){return this.ui.refresh({filter:this.data.v.filters[Number(e.detail.value)].key})},
    date(e){return this.ui.refresh({date:e.detail.value})},
    page(e){return this.ui.refresh({page:this.data.v.page+Number(e.currentTarget.dataset.step)})}
  };
}
// Only used if these files are copied into a separate, offline test project.
function demoPage(api){
  const demo=require('./guest_entry_ops_demo')(require('./guest_entry_ops'));
  return ownerPage({
    owner:async x=>(await demo).owner(x),
    deliver:async x=>(await demo).deliver(x)
  },content=>new Promise(resolve=>api.showModal({
    title:'离线演练',content,success:r=>resolve(r.confirm===true),fail:()=>resolve(false)
  })));
}
if(typeof Page==='function'&&typeof wx!=='undefined')Page(demoPage(wx));
module.exports={ownerPage,demoPage};
