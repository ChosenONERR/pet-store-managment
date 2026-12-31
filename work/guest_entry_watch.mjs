import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {sendPrivate,cli} from '../agent/notify_storefront_owner.mjs';
import policy from './guest_entry_policy.js';
import notice from './guest_entry_notice.js';
import storage from './guest_entry_trial/persist.js';

const kinds = new Set(['request','approve','refuse','simulated','pause','resume','block','unblock','revoke','limited']);
const ownerPath = new URL('../agent/state/lark_user_identity.json',import.meta.url);

// Dedicated test channel. Never convert a rehearsal into an owner-worker device event.
export function watchSession({read,send,now=Date.now}) {
  let cursor, busy=false, failed=false;
  return async function poll() {
    if (busy || failed) throw Error('STOP');
    busy=true;
    try {
      const {notices,policy:{revision}}=await read();
      if (!Number.isSafeInteger(revision) || revision<1 || revision<(cursor??0)) throw Error('VERSION');
      if (cursor===undefined) { cursor=revision; return 0; } // no historical backlog on start
      const fresh=notices.filter(e=>e.revision>cursor).reverse();
      if (fresh.length!==revision-cursor) throw Error('GAP');
      let sent=0;
      for (const e of fresh) {
        if (e.source!=='rehearsal' || !kinds.has(e.kind) || e.revision!==cursor+1 ||
            e.time>now()+5000 || now()-e.time>300000) throw Error('INVALID');
        const text='【门禁演练 · 不会开锁】\n'+notice.guestNotice(e)+
          (e.kind==='request'?'\n请进入商城开发版 → 门口进店 → 店主核对入口，核对本人及编号。':'');
        const key='trial-'+createHash('sha256').update(text).digest('hex').slice(0,40);
        await send(text,key);
        cursor=e.revision;
        sent++;
      }
      return sent;
    } catch (e) {
      failed=true;
      throw Error(e.message==='GAP'?'事件已超出保留范围，请核对店主面板。':'监听或私聊回执异常，已停止。请核对面板和飞书，不自动重发。');
    } finally { busy=false; }
  };
}

// The workstation owns the existing CLI sessions. No HTTP listener or scheduled job.
export async function reader(shelf) {
  const {storeCloud}=await import(pathToFileURL(resolve(shelf,'storefront/v2/checkout_p5_store_db.mjs')));
  const {pair,cli:cloud,api}=await storeCloud();
  const table=storage.collectionName;
  if ((await api('DescribeDatabaseACL',{CollectionName:table})).AclTag!=='ADMINONLY') throw Error();
  const config={appid:pair.appid,env:pair.env,owner:pair.owner,testers:[pair.guest],testerBatch:pair.identityBatch};
  const cmd=JSON.stringify([{TableName:table,CommandType:'QUERY',
    Command:JSON.stringify({find:table,filter:{_id:'rehearsal_v1'},limit:1})}]);
  return async()=>{
    const {results}=await cloud('db','nosql','execute','--command',cmd);
    const [row]=results[0];
    const rev=Number(row.rev?.$numberInt??row.rev?.$numberLong??row.rev?.$numberDouble??row.rev);
    return storage.restore({...policy,...notice,config},{...row,rev}).snapshot();
  };
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  let started=false;
  try {
    if (!process.argv[2] || process.argv[3]!=='--owner-rehearsal' || process.argv.length!==4) throw Error();
    const read=await reader(process.argv[2]);
    const owner=JSON.parse(await readFile(ownerPath,'utf8'));
    const poll=watchSession({read,send:(text,key)=>sendPrivate(text,key,owner,cli)});
    const end=Date.now()+3600000;
    await poll();
    started=true;
    console.log('门禁演练通知已就绪，仅接收此后 1 小时内的新事件。Ctrl+C 停止。');
    while(Date.now()<end) {
      await delay(1000);
      if(Date.now()>=end) break;
      const n=await poll();
      if(n) console.log('已取得飞书回执：'+n+' 条');
    }
    console.log('演练通知已结束。');
  } catch {
    console.error(started?'演练通知中断，请核对店主面板和飞书记录，未自动重试。':'演练通知未启动，请核对授权、目录与网络。');
    process.exitCode=1;
  }
}
