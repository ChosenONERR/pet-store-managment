// Build a local storefront copy only. Never upload or modify the shelf checkout.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {selfPhone} from './guest_entry_self_build.mjs';

const here=dirname(fileURLToPath(import.meta.url));
const asset=ext=>readFile(join(here,'guest_entry_door'+ext),'utf8');
const prefix='pages/door/';
const replaceOnce=(body,from,to)=>{
  assert.equal(body.split(from).length,2);
  return body.replace(from,to);
};

export async function composeDoor(store,guest,poster=null){
  const files=new Map(store);
  const get=k=>String(store.get('mini/'+k));
  const put=(k,v)=>files.set('mini/'+k,v);
  const config=JSON.parse(get('app.json'));
  assert(config.pages[0]==='pages/home'&&config.tabBar.list.some(t=>t.pagePath==='pages/home'));
  assert(!config.pages.some(p=>p.startsWith(prefix)));
  assert(![...store.keys()].some(k=>k.startsWith('mini/'+prefix)));
  assert.equal(JSON.parse(String(store.get('project.config.json'))).appid,
    JSON.parse(String(guest.get('project.config.json'))).appid);
  config.pages.push(prefix+'entry',prefix+'rider',prefix+'guest');
  put('app.json',JSON.stringify(config));
  const anchor='<template is="storeInfo" data="{{addressText:addressText,hasContact:hasContact}}"/>';
  put('pages/home.wxml',replaceOnce(get('pages/home.wxml'),anchor,anchor+
    '\n  <navigator class="door-arrival" url="/pages/door/entry"><text>到店开门</text><text>骑手取货 · 顾客进店　›</text></navigator>'));
  put('pages/home.wxss',String(store.get('mini/pages/home.wxss')||'')+
    '\n.door-arrival{display:flex;align-items:center;justify-content:space-between;padding:22rpx 28rpx;margin:18rpx 0;background:#ffcf32;color:#29271f;border-radius:22rpx;font-size:33rpx;font-weight:800}.door-arrival text:last-child{font-size:26rpx;font-weight:500}\n');
  for(const [name,title] of [['entry','到店开门'],['rider','骑手取货'],['guest','顾客进店 · 演练']]){
    put(prefix+name+'.json',JSON.stringify({navigationStyle:'default',navigationBarTitleText:title,
      navigationBarBackgroundColor:'#f6f6ec',navigationBarTextStyle:'black'}));
  }
  let image='';
  if(poster){
    assert(Buffer.isBuffer(poster)&&poster.length>32);
    const png=poster.subarray(0,8).toString('hex')==='89504e470d0a1a0a';
    assert(png||poster.subarray(0,3).toString('hex')==='ffd8ff');
    image='/'+prefix+'rider.'+(png?'png':'jpg');
    put(image.slice(1),poster);
  }
  put(prefix+'entry.js','Page({});');
  put(prefix+'entry.wxml',await asset('.wxml'));
  put(prefix+'entry.wxss',await asset('.wxss'));
  put(prefix+'rider.wxss','@import "./entry.wxss";');
  put(prefix+'rider.wxml',await asset('_rider.wxml'));
  put(prefix+'rider.js',await asset('.js')+'\nPage(doorPage('+JSON.stringify(image)+'));\n');

  // Cold launch from a door code skips the store home page. Use the store's
  // existing idempotent cloud initialization only after choosing the guest path.
  assert(get('source.js').includes('function connect()')&&get('source.js').includes('const environment ='));
  put('source.js',get('source.js')+'\nmodule.exports.connectDoorCloud=connect;\nmodule.exports.doorEnv=environment;\n');
  for(const k of ['store.svg','sha256.js','LICENSE.txt','guest_entry_self_page.js',
    'guest_entry_self_phone.js','guest_ble_probe/mini/samples.js','guest_ble_probe/mini/scanner.js']){
    const body=guest.get('mini/'+k);
    assert(body&&!/guest_pilot|ttlock|guest_entry_lock|createBLEConnection|wx\.request\(/i.test(body));
    put(prefix+k,body);
  }
  put(prefix+'guest.js',`const source=require('../../source');
const page=require('./guest_entry_self_phone').phonePage(wx,source.doorEnv,require('./sha256'));
const load=page.onLoad;
page.onLoad=function(){source.connectDoorCloud();load.call(this)};
Page(page);`);
  // Keep the storefront's global styles (.bar, .sheet, .body, etc.) out of this page.
  const markup=guest.get('mini/entry.wxml').replace('/store.svg','/pages/door/store.svg')
    .replace(/class="([a-z ]+)"/g,(_,value)=>'class="'+value.replace(/[a-z]+/g,'door-$&')+'"')
    .replace("'minor' : ''","'door-minor' : ''");
  put(prefix+'guest.wxml',markup);
  put(prefix+'guest.wxss',guest.get('mini/entry.wxss').replace(/\.([a-z]+)/g,'.door-$1'));
  return files;
}

async function build(){
  const local=file=>pathToFileURL(resolve(file));
  const {storePhone}=await import(local('storefront/v2/checkout_p5_store.mjs'));
  const {settings}=await import(local('storefront/v2/shelf_private.mjs'));
  const cfg=await settings();
  const {phone,wechat}=createRequire(import.meta.url)(resolve('outputs/xingban_shelf_cloud/mini/owner.js'));
  const cardImage=await readFile('outputs/xingban_shelf_cloud/mini/owner.png');
  const store=await storePhone(cfg,{phone,wechat,cardImage});
  const guest=await selfPhone('1798801646088',cfg);
  const poster=process.argv[2]?await readFile(process.argv[2]):null;
  const files=await composeDoor(store,guest,poster);
  const root=resolve(here,'../outputs/guest_door_'+Date.now());
  await mkdir(root);
  for(const [key,content] of files){
    assert(/^(project\.config\.json|mini\/[a-zA-Z0-9_./-]+)$/.test(key)&&!key.includes('..'));
    const file=join(root,'phone',key);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,content,{flag:'wx',mode:0o600});
  }
  console.log('local candidate',root.split('_').at(-1),'files',files.size,'rider image',!!poster);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  build().catch(e=>{console.error('build stopped',e.code||'check',e.stack?.split('\n').find(s=>s.includes('at ')&&s.includes('guest_entry_door.mjs'))?.split(':').slice(-2));process.exitCode=1});
