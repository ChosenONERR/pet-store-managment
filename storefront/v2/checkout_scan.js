// No camera or network here. One result callback per explicit scan, cancelled on exit.
function scanner(app,resolve) {
  let current, last;
  const added=new Map();
  const matches=entry=>entry && app.busy===entry.generation && app.lines[entry.id]===entry.qty &&
    // Quoting the cart refreshes display snapshots even when the SKU is unchanged.
    ["id","name","spec","minimum","stripsPerBox"].every(k=>app.snapshots[entry.id]?.[k]===entry.snapshot[k]) &&
    !app.busy.has(entry.id);
  function begin(mode) {
    if(mode!=="detail" && mode!=="cart") throw Error("未知扫码方式");
    const attempt=current={generation:app.busy};
    let used=false;
    return async scene=>{
      if(used || current!==attempt)return {state:"ignored"};
      used=true;
      if(typeof scene!=="string" || !/^t2_[A-Za-z0-9_-]{20}$/.test(scene))return {state:"invalid"};
      let result;
      try {result=await resolve(scene);}
      catch {return {state:current===attempt?"offline":"ignored"};}
      if(current!==attempt || attempt.generation!==app.busy)return {state:"ignored"};
      const product=result?.product;
      if(result?.state!=="ok")return {state:["invalid","review","removed"].includes(result?.state)?result.state:"offline"};
      if(!product || typeof product.id!=="string" || !/^p-\d{39}$/.test(product.id))return {state:"invalid"};
      if(mode==="detail")return {state:"detail",product};
      const {id,quantity}=product;
      if(app.busy.has(id))return {state:"busy"};
      const prior=app.lines[id]||0, minimum=product.minimum??1;
      if(prior && (app.unchecked.has(id)||!matches(added.get(id)) || added.get(id).scene!==scene))
        return {state:"reselect"};
      if(!Number.isSafeInteger(minimum)||minimum<1||!Number.isSafeInteger(quantity)||
          !product.inStock || Math.max(prior+1,minimum)>Math.min(quantity,9999))return {state:"stock"};
      if(!prior && Object.keys(app.lines).length>=100)return {state:"full"};
      app.applyLine(id,1,minimum,product,true);
      const qty=app.lines[id];
      if(!qty || qty===prior)return {state:"blocked"};
      last={id,qty,minimum,scene,generation:app.busy,snapshot:app.snapshots[id]};
      added.set(id,last);
      app.refreshCart?.();
      return {state:"added",id,qty};
    };
  }
  function cancel(){current=null;}
  function undo(){
    cancel();
    const entry=last;
    last=null;
    if(!matches(entry))return false;
    const {id,minimum}=entry;
    app.applyLine(id,-1,minimum,null,true);
    if(app.lines[id])added.set(id,{...entry,qty:app.lines[id]});
    else added.delete(id);
    app.refreshCart?.();
    return true;
  }
  return {begin,cancel,undo};
}
module.exports={scanner};
