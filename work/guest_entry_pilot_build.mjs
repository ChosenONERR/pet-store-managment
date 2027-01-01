// Run only from the verified shelf checkout. No deployment or preview in the builder.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {composePilot} from './guest_entry_pilot_page.mjs';
const work=dirname(fileURLToPath(import.meta.url));
const root=resolve(work,'../outputs/guest_pilot_'+Date.now());
const shelf=rel=>pathToFileURL(resolve(rel));
const src=rel=>readFile(join(work,rel),'utf8');
export function cloudSource(pilot) {
  // Remove all local worker and device paths from the package, not just the entrypoint.
  const cut=(text,start,end)=>{
    const a=text.indexOf(start),b=text.indexOf(end,a);
    assert(a>=0 && b>a);
    return text.slice(0,a)+text.slice(b);
  };
  let remote=cut(pilot,'// The host supplies','function encode');
  remote=cut(remote,'// For offline setup','export function pilotConfig');
  remote=cut(remote,'  async function dispatch','  return async(input,context)=>');
  remote=remote.replace('return dispatch(rev,state,time);','return rejected;');
  assert(!remote.includes('dispatch('));
  assert(!/attendedTransport|ttlock|guest_entry_lock|fetch\(|accessToken|clientSecret|credential/i.test(remote));
  return remote;
}

async function build() {
  const {settings}=await import(shelf('storefront/v2/shelf_private.mjs'));
  const {storePhone}=await import(shelf('storefront/v2/checkout_p5_store.mjs'));
  const cfg=await settings();
  const {phone,wechat}=createRequire(import.meta.url)(resolve('outputs/xingban_shelf_cloud/mini/owner.js'));
  const cardImage=await readFile('outputs/xingban_shelf_cloud/mini/owner.png');
  const original=await storePhone(cfg,{phone,wechat,cardImage});
  const files=await composePilot(original,cfg.env);
  const project=JSON.parse(String(files.get('project.config.json')));
  assert(project.appid===cfg.appid && project.miniprogramRoot==='mini/');
  const server=new Map();
  for(const file of ['guest_entry_trial/service.js','guest_entry_policy.js','guest_entry_notice.js'])
    server.set(file,await src(file));
  server.set('index.js',await src('guest_entry_pilot_cloud.js'));
  server.set('guest_entry_pilot.mjs',cloudSource(await src('guest_entry_pilot.mjs')));
  server.set('package.json',JSON.stringify({name:'guest-pilot',private:true,main:'index.js',
    dependencies:{'wx-server-sdk':'3.0.1',sax:'1.8.1'},overrides:{sax:'1.8.1'}}));
  const envVariables=Object.fromEntries(['APP','ENV','OWNER','BATCH','TESTER']
    .map(k=>['PILOT_'+k,'{{env.PILOT_'+k+'}}']));
  const template={envId:'{{env.PILOT_ENV}}',functionRoot:'.',functions:[{
    name:'guest_pilot',timeout:10,runtime:'Nodejs20.19',handler:'index.main',envVariables}]};
  await mkdir(root);
  async function save(rel,content) {
    const target=join(root,rel);
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,content,{flag:'wx',mode:0o600});
  }
  for(const [k,v] of files) {
    assert(/^(project\.config\.json|mini\/[a-zA-Z0-9_./-]+)$/.test(k) && !k.includes('..'));
    await save('phone/'+k,v);
  }
  for(const [k,v] of server)await save('cloud/guest_pilot/'+k,v);
  await save('cloud/cloudbaserc.json',JSON.stringify(template));
  console.log('built',root.split('_').at(-1),files.size,server.size);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  build().catch(e=>{console.error('build stopped',e.name,e.code||'check');process.exitCode=1});
