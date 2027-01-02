'use strict';

// Both the storefront and the printed code point here. No query controls the role or image.
function doorPage(poster){
  return {
    data:{poster,failed:false},
    imageError(){this.setData({failed:true})},
    enlarge(){
      if(!poster||this.data.failed)return;
      wx.previewImage({urls:[poster],fail:()=>{
        wx.showToast({title:'请直接长按页面上的码',icon:'none'});
      }});
    }
  };
}
module.exports={doorPage};
