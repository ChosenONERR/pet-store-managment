import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {dirname,resolve,join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const here=dirname(fileURLToPath(import.meta.url));
const read=name=>readFile(join(here,name),'utf8');
export async function preview({env,appid}){
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(env)&&/^wx[a-f0-9]{16}$/.test(appid));
  const files=new Map([
    ['project.config.json',JSON.stringify({appid,projectname:'宠速星进店授权联调',compileType:'miniprogram',
      miniprogramRoot:'mini/',setting:{es6:true,urlCheck:true}})],
    ['mini/app.js',"App({onLaunch(){wx.cloud.init({env:'"+env+"',traceUser:false})}});"],
    ['mini/app.json',JSON.stringify({pages:['access'],window:{navigationBarTitleText:'进店授权',
      navigationBarBackgroundColor:'#f6f6ef',navigationBarTextStyle:'black'}})],
    ['mini/access.js',"Page(require('./guest_entry_access_preview').page(wx,'"+env+"'));"],
    ['mini/guest_entry_access_client.js',await read('guest_entry_access_client.js')],
    ['mini/guest_entry_access_preview.js',await read('guest_entry_access_preview.js')],
    ['mini/access.wxml',await read('guest_entry_access_preview.wxml')],
    ['mini/access.wxss',(await read('guest_entry_ops_phone.wxss'))+
      '\n.panel{margin:28rpx 0}.visitor{padding:56rpx 36rpx;text-align:center}.explain{color:#627169;margin:16rpx 0 24rpx}.empty{text-align:center;padding:80rpx 0;color:#627169}'+
      '.symbol{width:92rpx;line-height:92rpx;border-radius:50%;margin:0 auto 28rpx;background:#ffd452;font-size:56rpx;font-weight:bold}'+
      '.ticket{background:#fff1c5;padding:20rpx;border-radius:18rpx}.ops .wide{margin:28rpx 0 0;line-height:96rpx}.ops .ops-foot{padding:4rpx 0}.ops-tab{font-size:28rpx}']
  ]);
  for(const text of files.values())assert(!/ACCESS_|[a-f0-9]{32}|ttlock|guest_guard|guest_pilot|wx\.request|[Bb]luetooth|\.database\(|unlock|sendMessage|openLocation|wx\.getLocation/.test(text));
  return files;
}
async function build(){
  const {settings}=await import(pathToFileURL(resolve('storefront/v2/shelf_private.mjs')));
  const {env,appid}=await settings();
  const files=await preview({env,appid});
  const tag=Date.now(),root=join(here,'../outputs/guest_access_preview_'+tag);
  await mkdir(root);await mkdir(join(root,'phone'));await mkdir(join(root,'phone','mini'));
  for(const [name,text] of files)await writeFile(join(root,'phone',name),text,{flag:'wx'});
  console.log('preview',tag,files.size);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  build().catch(()=>{console.error('preview build failed');process.exitCode=1});
