let initialized=false,cache;
async function call(data){
  if(!initialized){wx.cloud.init({env:"P2_ENV",traceUser:false});initialized=true;}
  const {result}=await wx.cloud.callFunction({name:"checkoutP2Trial",data});
  if(!result||result.denied)throw Error("验收不可用");
  return result;
}
async function products(){
  if(!cache)cache=call({action:"list"}).then(r=>r.items).catch(e=>{cache=null;throw e;});
  return cache;
}
// Only use short-lived picture links from the customer catalogue. Price, stock and
// identity always come from the separate, owner-authorized trial.
const pictures=new Map();
async function cover(id,large){
  const rows=await products(),sku=rows.find(p=>p.id===id);
  if(!sku||Date.now()>=Number("P2_UNTIL"))return "";
  const key=large?id:"thumbnails";
  let entry=pictures.get(key);
  if(!entry||entry.until<=Date.now()){
    const data=large?{action:"detail",id}:{action:"quote",ids:rows.map(p=>p.id),photos:true};
    const request=wx.cloud.callFunction({name:"shelfCustomer",data}).then(({result})=>{
      if(result?.revision!=="P2_REVISION")return new Map();
      const links=new Map();
      for(const item of large?[result.item]:result.items){
        const bound=rows.find(p=>p.id===item?.id);
        if(!bound||bound.spec!==item.spec||bound.code!==item.code)continue;
        const candidates=large?[...(item.gallery||[]),item.thumb]:[item.thumb];
        const url=candidates.find(v=>typeof v==="string"&&v.startsWith("https://"));
        if(url)links.set(item.id,url);
      }
      return links;
    });
    entry={request,until:Date.now()+600000};
    pictures.set(key,entry);
  }
  try{return (await entry.request).get(id)||"";}
  catch{
    if(pictures.get(key)===entry)pictures.delete(key);
    return "";
  }
}
const source={local:false,store:true,cover,cartKey:"petstar:p2:P2_BATCH",
  async detail(id){return (await products()).find(p=>p.id===id)||null;},
  async list({q="",category="",offset=0}={}){
    const rows=await products(),term=q.trim().replace(/^kw/i,"").toLowerCase();
    const hits=rows.filter(p=>(!category||p.category===category)&&[p.name,p.code,p.spec].some(v=>v.toLowerCase().includes(term)));
    return {items:hits.slice(offset,offset+5),categories:[...new Set(rows.map(p=>p.category))],
      total:hits.length,nextOffset:offset+5<hits.length?offset+5:null};
  }};
module.exports={selectSource:()=>source,idPattern:/^p-\d{39}$/,lookup:scene=>call({action:"scan",scene})};
