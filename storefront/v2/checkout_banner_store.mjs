import {mkdirSync,readdirSync,readFileSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {join} from "node:path";
import {defaults,validate} from "./checkout_banners.mjs";

export const localFolder=fileURLToPath(new URL("../../outputs/checkout_p3_banners/",import.meta.url));

// Single local process per request. Exclusive creation also guards two launch windows.
export function bannerStore(folder) {
  return versionStore(folder,validate,defaults);
}
export function versionStore(folder,validate,defaults) {
  function read() {
    let names;
    try { names=readdirSync(folder); }
    catch(e) {
      if(e.code!=="ENOENT")throw e;
      names=[];
    }
    const versions=names.map(name=>/^v([1-9]\d{0,14})\.json$/.exec(name))
      .filter(Boolean).map(m=>Number(m[1])).sort((a,b)=>b-a);
    const version=versions[0]||0;
    for(const n of versions) {
      let snapshot;
      try { snapshot=JSON.parse(readFileSync(join(folder,"v"+n+".json"),"utf8")); }
      catch(e) { if(e instanceof SyntaxError)continue; throw e; }
      if(snapshot?.version===n && !validate(snapshot.items))
        return {items:snapshot.items,version,...(version===n?{}:{recovered:n})};
    }
    return {items:defaults(),version,...(version?{recovered:0}:{})};
  }
  function save(draft) {
    if(validate(draft?.items))throw new Error("配置不完整");
    const current=read();
    if(current.version!==draft.version)return null;
    const version=current.version+1;
    mkdirSync(folder,{recursive:true});
    try {
      writeFileSync(join(folder,"v"+version+".json"),JSON.stringify({version,items:draft.items}),
        {flag:"wx",flush:true,mode:0o600});
    } catch(e) { if(e.code==="EEXIST")return null; throw e; }
    return version;
  }
  return {read,save};
}
