// Local attended host only. Reuse the CLI's CloudBase backend without spawning
// a CLI per operation. Only the idle poll can repeat a failed network read.
import {setTimeout as delay} from 'node:timers/promises';
const table='guest_pilot_state_v1',id='attended_v5';
const valid=n=>Number.isSafeInteger(n)&&n>=0;
function num(value) {
  const v=value?.$numberLong??value?.$numberInt??value?.$numberDouble??value;
  if(typeof v==='number')return v;
  return typeof v==='string'&&/^\d+(?:\.0+)?$/.test(v)?Number(v):NaN;
}
function check(ok){if(!ok)throw Error('pilot database check failed')}

export function pilotDocument(database) {
  async function execute(CommandType,command,poll=false) {
    const params={MgoCommands:[{TableName:table,CommandType,Command:JSON.stringify(command)}]};
    let response;
    for(let attempt=0;;attempt++) {
      try {response=await database.runCommands(params);break}
      catch(error) {
        if(!poll||CommandType!=='QUERY'||attempt>=2||
            /auth|credential|permission|signature|denied|invalid|expired/i.test(String(error?.code)))
          throw Error('pilot database operation unconfirmed');
        await delay(attempt===0?200:600);
      }
    }
    try {
      const {Data}=response;
      check(Array.isArray(Data)&&Data.length===1);
      const rows=JSON.parse(Data[0]);
      check(Array.isArray(rows)&&rows.length===1);
      return typeof rows[0]==='string'?JSON.parse(rows[0]):rows[0];
    } catch {throw Error('pilot database operation unconfirmed')}
  }
  return {
    async read({poll=false}={}) {
      const row=await execute('QUERY',{find:table,filter:{_id:id},limit:1},poll===true);
      check(row?._id===id&&row.start!=null&&row.rev!=null&&valid(num(row.start))&&valid(num(row.rev)));
      return {...row,start:num(row.start),rev:num(row.rev)};
    },
    async save(q,data) {
      check(q._id===id&&valid(q.rev)&&valid(q.start)&&
        Object.keys(q).every(k=>['_id','start','rev','binding'].includes(k))&&
        Object.keys(data).every(k=>['rev','binding','start','payload'].includes(k))&&
        typeof data.payload==='string'&&/^[a-f0-9]{64}$/.test(data.binding));
      if(q.start===0)check(q.rev===0&&data.rev===0&&valid(data.start)&&data.start>0&&
        /^[a-f0-9]{64}$/.test(q.binding));
      else check(!Object.hasOwn(data,'start')&&valid(data.rev)&&data.rev===q.rev+1);
      const result=await execute('UPDATE',{update:table,updates:[{q,u:{$set:data},upsert:false,multi:false}]});
      check((result?.writeErrors===undefined||Array.isArray(result.writeErrors)&&!result.writeErrors.length)&&
        !result?.writeConcernError&&!result?.err&&!result?.errmsg&&result?.n!=null&&
        (result.ok===undefined||num(result.ok)===1)&&[0,1].includes(num(result.n)));
      return num(result.n)===1;
    }
  };
}

export async function connectPilotStore(envId,shelf) {
  check(typeof envId==='string'&&envId.trim()&&process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0');
  const [{default:Manager},{default:toolbox}]=await Promise.all([
    import('@cloudbase/manager-node'),import('@cloudbase/toolbox')
  ]);
  // Read the existing sign-in only. No login, credential renewal or disk writes.
  const auth=await toolbox.getCredentialData({cwd:shelf});
  check(auth?.secretId&&auth.secretKey&&(!auth.envId||auth.envId===envId));
  const client=new Manager({envId,region:await toolbox.getRegion(),secretId:auth.secretId,
    secretKey:auth.secretKey,token:auth.token});
  return pilotDocument(client.database);
}
