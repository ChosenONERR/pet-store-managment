// Appended to the cloud data source in the customer build.
async function wishRequest(data) {
  if (!initialized) {
    wx.cloud.init({env:environment,traceUser:false});
    initialized = true;
  }
  const {result} = await wx.cloud.callFunction({name:"shelfWish",data});
  if (result?.denied === true) return {id:data.id,rejected:true};
  if (result?.id !== data.id) throw Error("心愿回执不符");
  if (result.queued === false && result.saved === true && result.notified === true) return result;
  if (result.queued === true && result.saved === false && result.notified === false) return result;
  throw Error("未确认心愿状态");
}
shelf.submitWish = ({id,text}) => wishRequest({action:"submit",id,text});
let watchNumber = 0;
shelf.watchWish = async ({id,receipt},update) => {
  const current = ++watchNumber;
  for (const delay of [3000,7000,15000,30000,30000]) {
    await new Promise(resolve=>setTimeout(resolve,delay));
    if (current !== watchNumber) return;
    let status;
    try { status = await wishRequest({action:"status",id,receipt}); }
    catch { continue; }
    if (current !== watchNumber) return;
    if (status.rejected) break;
    if (!status.queued) return update(status);
  }
  update({id,pending:true});
};
