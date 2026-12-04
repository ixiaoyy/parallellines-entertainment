import { setTimeout as wait } from 'node:timers/promises';

// One poller per distinct authorization; independently suspend failed bindings.
export function startWorkers(hub,matrix,wechat,rooms,{logger=()=>{},tickMs=1000}={}){
  const active=new Set(), failed=new Set();
  let stopped=false;
  function run(key,work){
    if(active.has(key)||failed.has(key)||stopped)return;
    active.add(key);
    void work().catch(()=>{failed.add(key);logger('POLL_SUSPENDED');}).finally(()=>active.delete(key));
  }
  async function pollWechat(row){
    const call=wechat.client(row.credentials);
    let cursor='';
    while(!stopped&&hub.hasLease(row.lease)){
      try{
        const r=await call('getupdates',{get_updates_buf:cursor},45000);
        if(r.msgs!==undefined&&!Array.isArray(r.msgs))throw Error('BAD_MESSAGES');
        for(const msg of r.msgs??[]){
          if(stopped||!hub.hasLease(row.lease))return;
          await hub.fromWechat(row.credentials.bot,msg);
        }
        if(typeof r.get_updates_buf==='string'&&r.get_updates_buf)cursor=r.get_updates_buf;
      }catch(e){
        if(e.code===-14||[401,403].includes(e.status))throw e;
        if(!stopped)await wait(4000);
      }
    }
  }
  async function pollMatrix(room){
    let cursor;
    while(!stopped&&rooms.get(room)?.enabled){
      try{
        const senders=hub.matrixSenders(room);
        if(!senders.length)return;
        const r=await matrix.sync(room,cursor,senders);
        if(!r||typeof r.next_batch!=='string'||!r.next_batch)throw Error('NO_CURSOR');
        const timeline=r.rooms?.join?.[room]?.timeline;
        if(timeline?.limited&&cursor){logger('MATRIX_TIMELINE_GAP');throw Error('GAP');}
        if(!stopped&&cursor)for(const e of timeline?.events??[]){
          if(stopped)break;
          await hub.fromMatrix(room,e);
        }
        cursor=r.next_batch;
      }catch(e){if(e.message==='GAP')throw e;if(!stopped)await wait(4000);}
    }
  }
  const tick=()=>{
    const leases=hub.leases(), keys=new Set([...leases.map(row=>row.lease),...rooms.keys()]);
    for(const key of failed)if(!keys.has(key))failed.delete(key);
    for(const row of leases)run(row.lease,()=>pollWechat(row));
    for(const room of rooms.keys())if(rooms.get(room)?.enabled&&hub.matrixSenders(room).length)run(room,()=>pollMatrix(room));
  };
  const timer=setInterval(tick,tickMs);timer.unref();tick();
  return ()=>{stopped=true;clearInterval(timer);};
}