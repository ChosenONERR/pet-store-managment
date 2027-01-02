import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {composeDoor} from './guest_entry_door.mjs';
import {readFile} from 'node:fs/promises';
const read=name=>readFile(new URL('./guest_entry_self_'+name,import.meta.url),'utf8');

async function fixture(){
  const project=JSON.stringify({appid:'demo'});
  const store=new Map([
    ['project.config.json',project],
    ['mini/app.js','existing logic'],
    ['mini/app.json',JSON.stringify({pages:['pages/home','pages/cart'],tabBar:{list:[{pagePath:'pages/home'}]}})],
    ['mini/pages/home.wxml','<template is="storeInfo" data="{{addressText:addressText,hasContact:hasContact}}"/>'],
    ['mini/pages/cart.js','preserved'],
    ['mini/source.js','const environment = "demo"; function connect(){}']
  ]);
  const guest=new Map([
    ['project.config.json',project],
    ['mini/entry.wxml',await read('phone.wxml')],
    ['mini/entry.wxss',await read('phone.wxss')]
  ]);
  for(const name of ['store.svg','sha256.js','LICENSE.txt','guest_entry_self_page.js',
    'guest_entry_self_phone.js','guest_ble_probe/mini/samples.js','guest_ble_probe/mini/scanner.js'])
    guest.set('mini/'+name,'fixture');
  return {store,guest};
}

test('商城首页与门口码共用选择页，原首页、购物车和其他入口保持不变',async()=>{
  const {store,guest}=await fixture();
  const result=await composeDoor(store,guest);
  assert.equal(result.get('mini/app.js'),store.get('mini/app.js'));
  assert.equal(result.get('mini/pages/cart.js'),'preserved');
  const pages=JSON.parse(result.get('mini/app.json')).pages;
  assert.equal(pages[0],'pages/home');
  assert.deepEqual(pages.slice(-3),['pages/door/entry','pages/door/rider','pages/door/guest']);
  assert.match(result.get('mini/pages/home.wxml'),/url="\/pages\/door\/entry"><text>到店开门/);
  assert.doesNotMatch(store.get('mini/pages/home.wxml'),/到店开门/);
  const role=result.get('mini/pages/door/entry.wxml');
  assert.match(role,/\/pages\/door\/rider[^]*我是骑手/);
  assert.match(role,/\/pages\/door\/guest[^]*我是顾客/);
  assert.doesNotMatch(result.get('mini/pages/door/entry.js'),/cloud|bluetooth|navigate/i);
  await assert.rejects(composeDoor(result,guest));
});

test('骑手只显示打包原图，缺图、加载失败和额外参数均不能发请求或启动蓝牙',async()=>{
  const {store,guest}=await fixture();
  const image=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(60)]);
  await assert.rejects(composeDoor(store,guest,Buffer.from('invalid')));
  for(const poster of [null,image]){
    const files=await composeDoor(store,guest,poster);
    const previews=[];
    let rider;
    const wx={previewImage:o=>previews.push(o.urls[0])};
    vm.runInNewContext(files.get('mini/pages/door/rider.js'),{module:{},wx,Page:v=>{rider=v}});
    rider.setData=patch=>Object.assign(rider.data,patch);
    assert.equal(rider.onLoad,undefined);
    rider.enlarge({query:{url:'untrusted'}});
    assert.deepEqual(previews,poster?['/pages/door/rider.png']:[]);
    const markup=files.get('mini/pages/door/rider.wxml');
    assert.match(markup,/show-menu-by-longpress="{{true}}"/);
    assert.match(markup,/长按[^]*保存图片[^]*扫一扫[^]*相册[^]*刚保存[^]*门上的原骑手码/);
    assert.doesNotMatch(markup,/长按识别/);
    assert.doesNotMatch(files.get('mini/pages/door/rider.js'),/saveImageToPhotosAlbum|chooseImage|chooseMedia|scanCode/);
    rider.imageError();
    rider.enlarge();
    assert.equal(previews.length,poster?1:0);
    assert.doesNotMatch(files.get('mini/pages/door/rider.js'),/guest_self|cloud|bluetooth|navigateToMiniProgram/i);
  }
});
test('只有打开顾客页才初始化商城云服务，样式互不干扰且按钮动作不变',async()=>{
  const {store,guest}=await fixture();
  const files=await composeDoor(store,guest);
  const calls=[];
  let page;
  const mocks={
    '../../source':{doorEnv:'demo',connectDoorCloud:()=>calls.push('init')},
    './guest_entry_self_phone':{phonePage:(_,env)=>({onLoad(){calls.push(env)}})},
    './sha256':()=>{}
  };
  vm.runInNewContext(files.get('mini/pages/door/guest.js'),{wx:{},require:key=>mocks[key],Page:p=>{page=p}});
  assert.deepEqual(calls,[]);
  page.onLoad();
  assert.deepEqual(calls,['init','demo']);
  assert.match(files.get('mini/pages/door/guest.wxml'),/action === 'cancel' \? 'door-minor'/);
  assert.match(files.get('mini/pages/door/guest.wxss'),/\.door-bar\{/);
  assert.doesNotMatch(files.get('mini/pages/door/guest.wxss'),/\.bar\{/);
});
