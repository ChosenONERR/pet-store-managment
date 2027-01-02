'use strict';
// wx-server-sdk adapter. Only point operations in a transaction. No implicit retries.
const collection='guest_access_v1';
const PAGE=8;

function store(db,prefix=''){
  function documents(source){
    const table=source.collection(collection);
    return {
      async get(key){
        const res=await table.doc(prefix+key).get();
        if(res?.data===null)return null;
        if(!res?.data||res.data._id!==prefix+key)throw Error();
        return {...res.data,_id:key};
      },
      async insert(key,row){
        const result=await table.add({data:{...row,_id:prefix+key}});
        if(!result||result._id!==prefix+key)throw Error();
      },
      async replace(key,row){
        const {_id,...data}=row;
        if(_id!==key)throw Error();
        const result=await table.doc(prefix+key).set({data});
        if(!result||result.errCode||result.stats?.created>0)throw Error();
      }
    };
  }
  return {
    get:documents(db).get,
    async atomic(work){
      const tx=await db.startTransaction();
      let committing=false;
      try{
        const reply=await work(documents(tx));
        committing=true;
        const result=await tx.commit();
        if(result?.errCode||result?.code)throw Error();
        return reply;
      }catch{
        if(!committing)try{await tx.rollback()}catch{/* never expose SDK errors */}
        throw Error();
      }
    },
    // Cursor is a unique server revision, not a database key or an offset.
    async page(filter,before,waitingAfter){
      if(prefix)throw Error();
      const where={...filter};
      if(before)where.version=db.command.lt(before);
      if(waitingAfter)where.until=db.command.gt(waitingAfter);
      const result=await db.collection(collection).where(where).orderBy('version','desc').limit(PAGE+1).get();
      if(!Array.isArray(result?.data)||result.data.length>PAGE+1)throw Error();
      return result.data;
    }
  };
}
module.exports={collection,PAGE,store};
