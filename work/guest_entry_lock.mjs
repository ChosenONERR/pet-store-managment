// Server-side transport only. No CLI, credential discovery, app or trial binding.
// The future attended host must reserve one command atomically, after independently
// checking the owner on site, live policy, rate window and single-use authorization.
export function attendedTransport({enabled=false,lockId,clientId,accessToken,claim,
  active,report,now=Date.now,request=globalThis.fetch}={}) {
  let used=false;
  const denied=()=>({status:'disabled',attempted:false});
  return async function sendOnce() {
    if (enabled!==true || used || !Number.isSafeInteger(lockId) || lockId<=0 ||
        ![clientId,accessToken].every(x=>typeof x==='string' && x.trim()) ||
        ![claim,active,report,request].every(x=>typeof x==='function')) return denied();
    used=true;
    let permit, time;
    try {
      permit=await claim(lockId);
      if (permit?.source!=='attended-owner' || permit.lockId!==lockId ||
          permit.approved!==true || permit.reserved!==true ||
          !Number.isSafeInteger(permit.revision) || permit.revision<1 ||
          !(permit.id === null && permit.scope === 'owner-device-test' ||
            typeof permit.id === 'string' && /^g[0-9]{1,8}$/.test(permit.id)) ||
          !Number.isSafeInteger(permit.issuedAt) ||
          await active(permit.revision)!==true) return denied();
      time=now();
      if(!Number.isSafeInteger(time) || time<permit.issuedAt || time-permit.issuedAt>=15000) return denied();
    } catch { return denied(); }

    let status='uncertain';
    try {
      const response=await request('https://cnapi.ttlock.com/v3/lock/unlock',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({clientId,accessToken,lockId:String(lockId),date:String(time)})
      });
      if(response.status===200) {
        const data=await response.json();
        if(data.errcode===0) status='unlocked';
        else if(Number.isInteger(data.errcode)) status='failed';
      }
    } catch { /* A timeout is never proof of failure. Do not replay. */ }
    let notified=false;
    try {
      const result=await report({source:'owner-worker',kind:status,id:permit.id,
        revision:permit.revision,time:now()});
      notified=result?.status==='sent';
    } catch { /* Report failure separately; never retry the command. */ }
    return {status,attempted:true,notified};
  };
}
