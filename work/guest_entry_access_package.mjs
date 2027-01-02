import {readFile} from 'node:fs/promises';

// Explicit in-memory allowlist. No build output, configuration files, admin commands or deployment.
export async function accessPackage(){
  const files=new Map();
  for(const name of ['guest_entry_access.js','guest_entry_access_store.js','guest_entry_notice.js']){
    files.set(name,await readFile(new URL(name,import.meta.url),'utf8'));
  }
  files.set('package.json',JSON.stringify({name:'guest-access',private:true,main:'index.js',
    dependencies:{'wx-server-sdk':'3.0.1',sax:'1.8.1'},overrides:{sax:'1.8.1'}}));
  files.set('index.js',[
    "'use strict';",
    "const cloud=require('wx-server-sdk');",
    "cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});",
    "const e=process.env;",
    "exports.main=require('./guest_entry_access').service({cloud,config:{",
    "  preview:true,batch:e.ACCESS_BATCH,tester:e.ACCESS_TESTER,",
    "  env:e.ACCESS_ENV,appid:e.ACCESS_APP,owner:e.ACCESS_OWNER,secret:e.ACCESS_SECRET",
    "}});"
  ].join('\n'));
  return files;
}
