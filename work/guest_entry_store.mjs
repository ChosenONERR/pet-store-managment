import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile, mkdir, writeFile} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const work=dirname(fileURLToPath(import.meta.url));
const page='pages/door/entry';
export async function compose(original,env) {
  const files=new Map(original);
  const get=k=>String(original.get('mini/'+k));
  const put=(k,v)=>files.set('mini/'+k,v);
  assert(env && typeof env==='string' && get('source.js').includes(env));
  const config=JSON.parse(get('app.json'));
  assert(config.pages[0]==='pages/home' && !config.pages.includes(page) && files.has('mini/owner.png'));
  config.pages.push(page);
  put('app.json',JSON.stringify(config));
  const home=get('pages/home.wxml');
  const anchor='<template is="guideEntry"/>';
  assert.equal(home.split(anchor).length,2);
  put('pages/home.wxml',home.replace(anchor,anchor+'\n  <navigator class="door-visit" url="/'+page+'"><text>门口进店</text><text>仅限演练 · 不开锁 →</text></navigator>'));
  put('pages/home.wxss',(original.has('mini/pages/home.wxss')?get('pages/home.wxss'):'')+
    '\n.door-visit{display:flex;justify-content:space-between;align-items:center;margin:20rpx 28rpx;padding:24rpx 28rpx;background:#ffcf32;color:#322017;font-size:32rpx;font-weight:800;border-radius:24rpx}.door-visit text:last-child{font-size:25rpx;font-weight:500}\n');
  assert.equal(get('app.js').split('App({').length,2);
  put('app.js',get('app.js').replace('App({','App({doorStore:true,trialEnv:'+JSON.stringify(env)+','));
  put(page+'.json',JSON.stringify({navigationStyle:'default',navigationBarTitleText:'宠速星 · 门口进店',
    navigationBarBackgroundColor:'#ffcf32',navigationBarTextStyle:'black'}));
  for(const name of ['entry.js','entry.wxml','entry.wxss','scanner.js','samples.js']) {
    const source=name.startsWith('entry.')?'guest_entry_trial':'guest_ble_probe';
    const body=await readFile(join(work,source,'mini',name),'utf8');
    assert(!/ttlock|accessToken|clientSecret|open_id|requestPayment|createBLEConnection|wx\.request\b/i.test(body));
    put('pages/door/'+name,body);
  }
  for(const [k,v] of original) {
    if(!['mini/app.json','mini/app.js','mini/pages/home.wxml','mini/pages/home.wxss'].includes(k))
      assert.equal(files.get(k),v);
  }
  return files;
}

// Run from the verified shelf checkout. Imported modules and card are local only.
export async function build(shelf) {
  const local=rel=>pathToFileURL(resolve(shelf,rel));
  const {storePhone}=await import(local('storefront/v2/checkout_p5_store.mjs'));
  const {settings}=await import(local('storefront/v2/shelf_private.mjs'));
  const cfg=await settings();
  const {phone,wechat}=createRequire(import.meta.url)(resolve(shelf,'outputs/xingban_shelf_cloud/mini/owner.js'));
  const cardImage=await readFile(local('outputs/xingban_shelf_cloud/mini/owner.png'));
  const original=await storePhone(cfg,{phone,wechat,cardImage});
  const files=await compose(original,cfg.env);
  const project=JSON.parse(String(files.get('project.config.json')));
  assert(project.appid===cfg.appid && project.miniprogramRoot==='mini/');
  const root=resolve(work,'../outputs/guest_store_'+Date.now());
  await mkdir(root);
  for(const [k,v] of files) {
    assert(/^(project\.config\.json|mini\/[a-zA-Z0-9_./-]+)$/.test(k) && !k.includes('..'));
    const path=join(root,'phone',k);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,v,{flag:'wx',mode:0o600});
  }
  return join(root,'phone');
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {console.log(await build(process.cwd()))}
  catch(e){console.error('组装未通过', e.code || 'CHECK',e.stack?.split('\n').find(s=>s.includes('at ')&&s.includes('guest_entry_store.mjs'))?.split(':').slice(-2));process.exitCode=1}
}
