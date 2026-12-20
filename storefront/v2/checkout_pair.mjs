// Offline only: a single test process hosts both ends. Never deploy this mailbox.
export function memoryPair(now = Date.now) {
  let current;
  function live() {
    return current && current.request.until > now();
  }
  return {
    exchange(request,signal) {
      return new Promise((resolve,reject)=>{
        if (live() || signal.aborted) return reject(Error("不可申请"));
        const entry = current = {request,resolve};
        signal.addEventListener("abort",()=>{
          if (current===entry) current=null;
          resolve(null);
        },{once:true});
      });
    },
    pending() { return live() ? {...current.request} : null; },
    decide(requestId,choice) {
      if (!live() || current.request.requestId!==requestId ||
          !["approve","reject"].includes(choice)) return false;
      const entry=current;
      current=null;
      entry.resolve({...entry.request,choice});
      return true;
    }
  };
}
