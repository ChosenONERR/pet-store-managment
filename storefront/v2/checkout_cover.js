// Image state belongs to the visible SKU, never to a cart snapshot.
Component({
  properties:{sku:String,large:Boolean},
  data:{src:"",loaded:false},
  observers:{
    "sku,large"(sku,large){
      const request=this.request={};
      this.setData({src:"",loaded:false});
      if(!sku)return;
      Promise.resolve().then(()=>getApp().source?.cover?.(sku,large)).then(src=>{
        if(this.request===request&&src)this.setData({src});
      }).catch(()=>{}); // Offline or missing picture: leave the paw visible.
    }
  },
  lifetimes:{detached(){this.request=null;}},
  methods:{
    readyImage(e){
      if(e.currentTarget.dataset.sku===this.data.sku&&this.data.src)this.setData({loaded:true});
    },
    failedImage(e){
      if(e.currentTarget.dataset.sku===this.data.sku)this.setData({src:"",loaded:false});
    }
  }
});
