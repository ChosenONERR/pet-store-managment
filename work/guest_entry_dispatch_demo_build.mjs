import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {accessPackage} from './guest_entry_access_package.mjs';
const read=name=>readFile(new URL(name,import.meta.url),'utf8');

export async function demoPackage(){
  const files=await accessPackage();
  const adapter=files.get('guest_entry_access_store.js');
  assert.equal(adapter.split('guest_access_v1').length,2);
  files.set('guest_entry_access_store.js',adapter.replace('guest_access_v1','guest_dispatch_v1'));
  for(const name of ['guest_entry_dispatch_flow.mjs','guest_entry_dispatch_demo.mjs'])
    files.set(name,await read(name));
  files.set('package.json',JSON.stringify({...JSON.parse(files.get('package.json')),name:'guest-dispatch'}));
  files.set('index.js',[
    "'use strict';",
    "const cloud=require('wx-server-sdk');",
    'cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});',
    'const e=process.env;',
    'const config=Object.freeze({preview:true,appid:e.DEMO_APP,env:e.DEMO_ENV,',
    'owner:e.DEMO_OWNER,batch:e.DEMO_BATCH,tester:e.DEMO_TESTER,secret:e.DEMO_SECRET});',
    "const ready=import('./guest_entry_dispatch_demo.mjs').then(m=>m.demo({cloud,config}));",
    "exports.main=async(event,context)=>{try{return await (await ready)(event,context)}",
    "catch{return {stage:'unavailable'}}};"
  ].join('\n'));
  for(const text of files.values())assert(!/guest_access_v1|guest_entry_lock|ttlock|feishu\.cn|https?:|fetch\(|accessToken|clientId|lockId|require\(['"](?:http|net|tls)/i.test(text));
  return files;
}

export async function phonePackage({appid,env}){
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(env)&&/^wx[a-f0-9]{16}$/.test(appid));
  const files=new Map([
    ['project.config.json',JSON.stringify({appid,projectname:'宠速星无锁演练',compileType:'miniprogram',
      miniprogramRoot:'mini/',setting:{es6:true,urlCheck:true}})],
    ['mini/app.js',"App({onLaunch(){wx.cloud.init({env:'"+env+"',traceUser:false})}});"],
    ['mini/app.json',JSON.stringify({pages:['demo'],window:{navigationBarTitleText:'无锁演练',
      navigationBarBackgroundColor:'#f6f6ef',navigationBarTextStyle:'black'}})],
    ['mini/demo.js',"Page(require('./guest_entry_dispatch_demo_phone').page(wx,'"+env+"'));"],
    ['mini/guest_entry_dispatch_demo_phone.js',await read('guest_entry_dispatch_demo_phone.js')],
    ['mini/demo.wxml',await read('guest_entry_dispatch_demo_phone.wxml')],
    ['mini/demo.wxss',(await read('guest_entry_ops_phone.wxss'))+
      '\n.ops-box{padding:46rpx 34rpx;margin:40rpx 0}.ops-title{display:block;margin:22rpx 0}.ops .wide{margin:32rpx 0 0;line-height:94rpx}.detail{margin:20rpx 0 36rpx;line-height:1.7;color:#536359}.ops-btn{margin:10rpx 0}.ops-foot{text-align:center}']
  ]);
  for(const text of files.values())assert(!/DEMO_(APP|OWNER|BATCH|TESTER|SECRET|ENV)|[a-f0-9]{32}|ttlock|guest_access|wx\.request|bluetooth|\.database\(|unlock|wx\.getLocation/i.test(text));
  return files;
}
async function build(){
  const {settings}=await import(pathToFileURL(resolve('storefront/v2/shelf_private.mjs')));
  const files=await phonePackage(await settings());
  const tag=Date.now(),root=fileURLToPath(new URL('../outputs/guest_dispatch_demo_'+tag+'/',import.meta.url));
  await mkdir(root);await mkdir(join(root,'phone'));await mkdir(join(root,'phone','mini'));
  for(const [name,text] of files)await writeFile(join(root,'phone',name),text,{flag:'wx'});
  console.log('preview',tag,files.size);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  build().catch(()=>{console.error('preview build failed');process.exitCode=1});
