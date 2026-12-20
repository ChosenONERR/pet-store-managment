// Included only in the isolated P2 project. A scan is never a payment or reservation.
const {scanner}=require("./checkout_scan");
const resolve=require("./checkout_lookup");
const saleUnit=require("./checkout_unit");

const notices={
  invalid:"请扫本店的商品价签", removed:"商品已下架，请重新选购",
  review:"规格待核对，请联系店主", offline:"暂时无法核对，请重试",
  busy:"正在更新，请稍后再扫", stock:"余量不足，未添加",
  full:"购物车已满，请先整理", blocked:"未添加，请核对商品",
  reselect:"购物车已有此商品，请用加减键调整"
};

function sceneOf(response){
  if(response?.path){
    const m=typeof response.path==="string"&&response.path.match(/^\/?pages\/catalog\?scene=(t2_[\w-]{20})$/);
    return m?m[1]:"";
  }
  return response?.result;
}

// The catalog is a tab: onLoad alone misses later entrances on a warm launch.
function enter(app,options){
  if(app.singlePage)return;
  if(options?.path==="pages/catalog" && options.query?.scene!==undefined)
    app.route={scan:options.query.scene};
}

async function view(page,scene){
  const app=getApp(), pending=page.pending={};
  page.setData({opening:true,detail:null});
  app.overlay(true);
  const result=await scanner(app,resolve).begin("detail")(scene);
  if(page.pending!==pending)return;
  if(result.state==="detail"){
    return page.open({currentTarget:{dataset:{id:result.product.id}}},result.product);
  }
  page.close();
  wx.showToast({title:notices[result.state]||"请重新扫码",icon:"none"});
}

function stop(page){
  page.reader?.cancel();
  page.attempt=null;
  page.setData({scanning:false});
}
function reset(page){
  stop(page);
  page.setData({scanMessage:"",canUndo:false});
}

const cart={
  stopScanScroll(){},
  closeScan(){
    if(this.data.scanItem){
      this.setData({scanItem:null});
      getApp().overlay(false);
    }
  },
  pauseScan(){
    this.closeScan();
    if(this.attempt?.camera)this.attempt.hidden=true;
    else stop(this);
  },
  resumeScan(){
    const ticket=this.attempt;
    if(!ticket?.hidden)return;
    ticket.hidden=false;
    if(ticket.resume)ticket.resume();
  },
  scanNext(){
    if(this.attempt||this.confirming||getApp().singlePage)return;
    this.closeScan();
    const app=getApp();
    if(!this.reader)this.reader=scanner(app,resolve);
    const accept=this.reader.begin("cart");
    const ticket=this.attempt={camera:true};
    this.setData({scanning:true});
    let handled=false;
    const finish=async (response,error)=>{
      if(handled||ticket!==this.attempt)return;
      if(ticket.hidden){
        if(!ticket.resume)ticket.resume=()=>finish(response,error);
        return;
      }
      ticket.camera=false;
      handled=true;
      let patch={};
      try{
        if(error){
          if(!/cancel/i.test(error.errMsg||""))patch.scanMessage="相机未打开，可检查权限或手动找货";
        }else{
          const result=await accept(sceneOf(response));
          if(ticket!==this.attempt)return;
          if(result.state==="added"){
            const item=app.snapshots[result.id];
            const label=item.spec||item.name;
            const unit=saleUnit(item);
            patch={scanMessage:"已加 "+label+" · 共 "+result.qty+" "+unit,canUndo:true,
              scanItem:{id:result.id,name:item.name,spec:item.spec,code:item.code,shelf:item.shelf,unit,
                price:(item.discountPrice||item.originalPrice).toFixed(2),qty:result.qty}};
            app.overlay(true);
          }else if(result.state!=="ignored"){
            patch={scanMessage:notices[result.state]||notices.invalid,canUndo:false};
          }
        }
      }catch{patch.scanMessage="请先核对购物车再重试";}
      if(ticket===this.attempt){
        this.attempt=null;
        this.setData({...patch,scanning:false});
        if(patch.scanItem)wx.showToast({title:"已加入购物车",icon:"none",duration:1400});
        else if(patch.scanMessage)wx.showToast({title:patch.scanMessage,icon:"none"});
      }
    };
    try{
      wx.scanCode({onlyFromCamera:true,scanType:["qrCode","wxCode"],
        success:result=>finish(result),fail:error=>finish(null,error||{})});
    }catch{finish(null,{});}
  },
  undoScan(){
    if(this.attempt||!this.data.canUndo)return;
    const done=this.reader?.undo();
    this.closeScan();
    this.setData({canUndo:false,scanMessage:done?"已撤销上次扫码":"购物车已变化，请用加减键调整"});
  }
};
module.exports={cart,stop,reset,view,enter};
