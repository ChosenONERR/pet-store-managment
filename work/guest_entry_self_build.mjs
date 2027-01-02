// From the shelf checkout, pass the timestamp of a fresh local deps-only output.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const work=dirname(fileURLToPath(import.meta.url));
const read=file=>readFile(join(work,file),'utf8');

export async function selfPhone(batch,{appid,env}){
  assert(/^\d{13}$/.test(batch));
  const root=resolve(work,'../outputs/guest_self_'+batch);
  assert(/^wx[a-f0-9]{16}$/.test(appid)&&/^xingban-pet-[a-z0-9]{17}$/.test(env));
  const deps=join(root,'deps');
  const lib=JSON.parse(await readFile(join(deps,'package-lock.json'))).packages['node_modules/js-sha256'];
  assert(lib.version==='0.11.1'&&lib.integrity==='sha512-o6WSo/LUvY2uC4j7mO50a2ms7E/EAdbP0swigLV+nzHKTTaYnaLIWJ02VdXrsJX0vGedDESQnLsOekr94ryfjg==');
  const dep=file=>readFile(join(deps,'node_modules/js-sha256',file),'utf8');
  // Mini-programs provide CommonJS, but no Node crypto or Buffer.
  const sha=(await dep('src/sha256.js')).replace(/var NODE_JS = [^;]+;/,'var NODE_JS = false;')
    .replace(/var nodeWrap = [\s\S]*?var createHmacOutputMethod/,'var createHmacOutputMethod');
  assert(!sha.includes('require(')&&sha.includes('module.exports'));
  const svg=(await read('guest_entry_self.html')).match(/<svg class="hero"[^>]+>([\s\S]*?)<\/svg>/)[1];
  const phone=new Map([
    ['project.config.json',JSON.stringify({appid,projectname:'guest_self',compileType:'miniprogram',
      miniprogramRoot:'mini/',setting:{es6:true,minified:true}})],
    ['mini/app.js',"App({onLaunch(){wx.cloud.init({traceUser:false,env:"+JSON.stringify(env)+"})},env:"+JSON.stringify(env)+"});"],
    ['mini/app.json',JSON.stringify({pages:['entry'],window:{navigationBarTitleText:'宠速星 · 进店演练',
      navigationBarBackgroundColor:'#f6f6ec',navigationBarTextStyle:'black',backgroundColor:'#f6f6ec'}})],
    ['mini/entry.js',"const {phonePage}=require('./guest_entry_self_phone');\nPage(phonePage(wx,getApp().env,require('./sha256')));"],
    ['mini/entry.wxml',await read('guest_entry_self_phone.wxml')],
    ['mini/entry.wxss',await read('guest_entry_self_phone.wxss')],
    ['mini/sha256.js',sha],['mini/LICENSE.txt',await dep('LICENSE.txt')],
    ['mini/store.svg','<svg xmlns="http://www.w3.org/2000/svg" width="396" height="210" viewBox="0 0 396 210">'+svg+'</svg>']
  ]);
  for(const f of ['guest_entry_self_phone.js','guest_entry_self_page.js','guest_ble_probe/mini/samples.js','guest_ble_probe/mini/scanner.js'])
    phone.set('mini/'+f,await read(f));
  return phone;
}

async function build(batch){
  const {settings}=await import(pathToFileURL(resolve('storefront/v2/shelf_private.mjs')));
  const phone=await selfPhone(batch,await settings());
  const root=resolve(work,'../outputs/guest_self_'+batch);
  const server=new Map([
    ['index.js',`const cloud=require('wx-server-sdk');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const e=process.env;
exports.main=require('./guest_entry_self_cloud').service({cloud,config:{
  env:e.SELF_ENV,appid:e.SELF_APP,owner:e.SELF_OWNER,testerBatch:e.SELF_BATCH,testers:[e.SELF_TESTER]}});
`],
    ['package.json',JSON.stringify({name:'guest-self',private:true,main:'index.js',
      dependencies:{'wx-server-sdk':'3.0.1',sax:'1.8.1'},overrides:{sax:'1.8.1'}})]
  ]);
  for(const f of ['guest_entry_self_cloud.js','guest_entry_trial/service.js','guest_entry_policy.js','guest_entry_notice.js'])
    server.set(f,await read(f));
  const envVariables=Object.fromEntries(['APP','ENV','OWNER','BATCH','TESTER']
    .map(k=>['SELF_'+k,'{{env.SELF_'+k+'}}']));
  const config={envId:'{{env.SELF_ENV}}',functionRoot:'.',functions:[{name:'guest_self',timeout:10,
    runtime:'Nodejs20.19',handler:'index.main',envVariables}]};
  for(const code of [...phone.values(),...server.values()])
    assert(!/ttlock|guest_entry_lock|guest_pilot|attended_v|wx\.request\(|connectBLE|createBLEConnection|accessToken|clientSecret|fetch\(/i.test(code));
  for(const dir of ['phone','cloud'])await mkdir(join(root,dir));
  async function save(path,body){
    const dest=join(root,path);
    await mkdir(dirname(dest),{recursive:true});
    await writeFile(dest,body,{flag:'wx',mode:0o600});
  }
  for(const [path,body] of phone)await save('phone/'+path,body);
  for(const [path,body] of server)await save('cloud/guest_self/'+path,body);
  await save('cloud/cloudbaserc.json',JSON.stringify(config));
  console.log('built',batch,phone.size,server.size);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  build(process.argv[2]).catch(e=>{console.error('build stopped',e.name,e.code||'check');process.exitCode=1});
