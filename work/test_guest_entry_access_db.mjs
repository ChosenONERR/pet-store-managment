import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import {store} from './guest_entry_access_store.js';

// SDK-shaped transaction double. Separate snapshots represent separate cloud invocations.
// Only successful commits publish updates. No filesystem, database connection or credentials.
export function database(seed){
  let state=new Map([[seed._id,structuredClone(seed)]]),revision=0;
  const counters={reads:0,queries:0,writes:0,commits:0,conflicts:0,returned:0};
  const fault={};
  function collection(data,write){
    return name=>{
      assert.equal(name,'guest_access_v1');
      function save(key,row){
        fault.beforeWrite?.(row);
        if(fault.failOn===row.type)throw Error('private test error');
        write();
        data.set(key,structuredClone({...row,_id:key}));
      }
      return {
        doc(key){
          return {
            async get(){
              counters.reads++;
              if(fault.offline)throw Error('private test error');
              return {data:structuredClone(data.get(key)??null)};
            },
            async set({data:row}){
              assert.ok(data.has(key));
              assert.ok(!Object.hasOwn(row,'_id'));
              save(key,row);
              return {stats:{updated:1,created:0}};
            }
          };
        },
        async add({data:row}){
          if(data.has(row._id))throw Error('duplicate');
          save(row._id,row);
          return {_id:row._id};
        },
        where(filter){
          assert.ok(!write&&filter.scope&&filter.type);
          return {
            orderBy(key,way){
              assert.equal(key,'version');assert.equal(way,'desc');
              return this;
            },
            limit(n){assert.equal(n,9);this.n=n;return this},
            async get(){
              assert.equal(this.n,9);counters.queries++;
              const rows=[...data.values()].filter(row=>Object.entries(filter).every(([k,value])=>
                value?.lt!==undefined?row[k]<value.lt:value?.gt!==undefined?row[k]>value.gt:row[k]===value))
                .sort((a,b)=>b.version-a.version).slice(0,this.n);
              counters.returned+=rows.length;
              return {data:structuredClone(rows)};
            }
          };
        }
      };
    };
  }
  const sdk=opts=>{
    assert.deepEqual(opts,{throwOnNotFound:false});
    return {
      command:{lt:lt=>({lt}),gt:gt=>({gt})},
      collection:collection(state),
      async startTransaction(){
        const snapshot=structuredClone(state),prior=revision;
        let writes=0;
        return {
          collection:collection(snapshot,()=>{writes++}),
          async rollback(){},
          async commit(){
            if(!writes)return {};
            if(prior!==revision){counters.conflicts++;throw Error('conflict')}
            if(fault.reject)throw Error('aborted');
            revision++;state=snapshot;counters.writes+=writes;counters.commits++;
            if(fault.lost===counters.commits)throw Error('commit reply lost');
            return {};
          }
        };
      }
    };
  };
  return {sdk,counters,fault,rows:()=>[...state.values()]};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  test('transaction cannot create duplicate ids or expose a rolled-back update',async()=>{
    const db=database({_id:'control',revision:1});
    const repo=store(db.sdk({throwOnNotFound:false}));
    await assert.rejects(repo.atomic(async tx=>{
      await tx.replace('control',{_id:'control',revision:2});
      await tx.insert('control',{revision:3});
    }));
    assert.equal((await repo.get('control')).revision,1);
    assert.equal(db.counters.commits,0);
  });
}
