import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {demoPackage,phonePackage} from './guest_entry_dispatch_demo_build.mjs';
import {directPackage} from './guest_entry_direct_build.mjs';
const read=name=>readFile(new URL(name,import.meta.url),'utf8');
async function scoped(files){
  const name='guest_entry_access_store.js',src=files.get(name);
  assert(src.includes("function store(db,prefix='')")&&src.includes("collection='guest_dispatch_v1'"));
  files.set(name,src.replace("function store(db,prefix='')","function store(db,prefix='b2_')"));
  files.set('guest_entry_business.mjs',await read('guest_entry_business.mjs'));
  return files;
}

export async function businessDispatch(){
  const files=await scoped(await demoPackage());
  files.set('guest_entry_business_fault.mjs',await read('guest_entry_business_fault.mjs'));
  files.set('index.js',[
    "'use strict';",
    "const cloud=require('wx-server-sdk');",
    'cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});',
    'const e=process.env;',
    'const config=Object.freeze({preview:true,appid:e.DEMO_APP,env:e.DEMO_ENV,',
    'owner:e.DEMO_OWNER,batch:e.DEMO_BATCH,tester:e.DEMO_TESTER,secret:e.DEMO_SECRET});',
    "const ready=Promise.all([import('./guest_entry_dispatch_demo.mjs'),import('./guest_entry_business.mjs'),",
    "import('./guest_entry_business_fault.mjs')]).then(([d,b,f])=>{",
    "const publish=b.publisher(cloud);return {run:d.demo({cloud,config,publish}),fault:f.faultTrial({cloud,publish})}});",
    "exports.main=async(event,context)=>{try{const d=await ready;",
    "if(event?.action==='fault02')return await d.fault(event);return await d.run(event,context)}",
    "catch{return {stage:'unavailable'}}};"
  ].join('\n'));
  for(const src of files.values())assert(!/guest_access_v1|ttlock|guest_entry_lock|https?:|NOTICE_SECRET|fetch\(/i.test(src));
  return files;
}
export async function businessNotice(){
  const files=await scoped(await directPackage());
  files.delete('guest_entry_direct.mjs');
  files.set('index.js',[
    "'use strict';",
    "const cloud=require('wx-server-sdk');",
    'const e=process.env;',
    'const config=Object.freeze({appId:e.NOTICE_APP,openId:e.NOTICE_OWNER,',
    'appSecret:e.NOTICE_SECRET,recipientPin:e.NOTICE_PIN});',
    'cloud.init({env:e.NOTICE_ENV});',
    "const ready=Promise.all([import('./guest_entry_business.mjs'),import('./guest_entry_dispatch_feishu.mjs')])",
    ".then(([b,f])=>{const channel=event=>f.ownerChannel({...config,enabled:true,source:'business',scope:event.scope,since:event.time,request:globalThis.fetch});",
    "const receive=b.receiver({cloud,notify:event=>channel(event)(null,event)});",
    "return event=>{if(event?.action==='check'){channel({scope:'0'.repeat(64),time:Date.now()});return {status:'ready02'}}",
    "return receive(event)}});",
    "exports.main=async event=>{try{return await (await ready)(event)}catch{return {status:'unavailable'}}};"
  ].join('\n'));
  for(const src of files.values())assert(!/guest_access_v1|ttlock|guest_entry_lock|directSmoke|DEMO_SECRET|console\./i.test(src));
  return files;
}
export async function businessPhone(settings){
  const files=await phonePackage(settings);
  files.set('mini/demo.js',"Page(require('./guest_entry_dispatch_demo_phone').page(wx,'"+settings.env+"',2));");
  files.set('mini/demo.wxml',files.get('mini/demo.wxml').replace('无锁联调 01','无锁联调 02'));
  return files;
}
async function build(){
  const {settings}=await import(pathToFileURL(resolve('storefront/v2/shelf_private.mjs')));
  const files=await businessPhone(await settings());
  const tag=Date.now(),root=fileURLToPath(new URL('../outputs/guest_dispatch_demo_'+tag+'/',import.meta.url));
  await mkdir(root);await mkdir(join(root,'phone'));await mkdir(join(root,'phone','mini'));
  for(const [name,text] of files)await writeFile(join(root,'phone',name),text,{flag:'wx'});
  console.log('preview',tag,files.size);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  build().catch(()=>{console.error('preview build failed');process.exitCode=1});
