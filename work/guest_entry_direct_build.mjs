import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {accessPackage} from './guest_entry_access_package.mjs';

// No CLI, client handlers, manual retry endpoint, previous notification queue or device modules.
export async function directPackage(){
  const source=await accessPackage();
  const adapter=source.get('guest_entry_access_store.js');
  assert.equal(adapter.split('guest_access_v1').length,2);
  const files=new Map([
    ['guest_entry_access_store.js',adapter.replace('guest_access_v1','guest_dispatch_v1')],
    ['guest_entry_notice.js',source.get('guest_entry_notice.js')],
    ['package.json',JSON.stringify({...JSON.parse(source.get('package.json')),name:'guest-notice'})]
  ]);
  for(const name of ['guest_entry_dispatch_feishu.mjs','guest_entry_direct.mjs'])
    files.set(name,await readFile(new URL(name,import.meta.url),'utf8'));
  files.set('index.js',[
    "'use strict';",
    "const cloud=require('wx-server-sdk');",
    'const e=process.env;',
    'const config=Object.freeze({env:e.NOTICE_ENV,appId:e.NOTICE_APP,openId:e.NOTICE_OWNER,',
    'appSecret:e.NOTICE_SECRET,recipientPin:e.NOTICE_PIN});',
    'cloud.init({env:config.env});',
    "const ready=import('./guest_entry_direct.mjs').then(m=>m.directService({cloud,config,request:globalThis.fetch}));",
    "exports.main=async(event,context)=>{try{return await (await ready)(event,context)}",
    "catch{return {status:'unconfirmed'}}};"
  ].join('\n'));
  for(const text of files.values())assert(!/guest_access_v1|guest_entry_lock|ttlock|guest_entry_dispatch_demo|child_process|console\.|DEMO_SECRET|ACCESS_SECRET/i.test(text));
  return files;
}
