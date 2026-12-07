import { setTimeout as wait } from 'node:timers/promises';

// One poller per distinct authorization; independently suspend failed bindings.
export function startWorkers(hub,matrix,wechat,rooms,{logger=()=>{},tickMs=1000}={}){
  const active=new Set(), failed=new Set(), paused=new WeakSet();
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
  async function pollMatrix(bot){
    let cursor, previous=new Map();
    while(!stopped){
      // 一个 Matrix 设备只持有一条 /sync 游标；按房间隔离断层和开关生命周期。
      const group=[...rooms].filter(([id,cfg])=>cfg.bot===bot&&cfg.enabled&&!paused.has(cfg)&&hub.matrixSenders(id).length);
      if(!group.length)return;
      try{
        const r=await matrix.sync(group,cursor);
        if(!r||typeof r.next_batch!=='string'||!r.next_batch)throw Error('NO_CURSOR');
        if(cursor)for(const [room,cfg] of group){
          if(stopped)break;
          if(rooms.get(room)!==cfg||previous.get(room)!==cfg)continue;
          const timeline=r.rooms?.join?.[room]?.timeline;
          if(timeline?.limited){
            paused.add(cfg);
            logger('MATRIX_TIMELINE_GAP');
            continue;
          }
          const senders=new Set(hub.matrixSenders(room));
          senders.add(cfg.bot);
          for(const e of timeline?.events??[]){
            if(stopped||rooms.get(room)!==cfg)break;
            if((!senders.has(e.sender)&&!(cfg.wideSince!==undefined&&hub.roomHuman?.(e.sender)))||(cfg.since??0)>e.origin_server_ts)continue;
            const clear=await matrix.decode(room,cfg,e,r.keysSynced);
            if(clear)await hub.fromMatrix(room,clear);
          }
        }
        previous=new Map(group);
        cursor=r.next_batch;
      }catch{if(!stopped)await wait(4000);}
    }
  }
  const tick=()=>{
    const leases=hub.leases();
    for(const key of failed)if(!leases.some(row=>row.lease===key))failed.delete(key);
    for(const row of leases)run(row.lease,()=>pollWechat(row));
    const bots=new Set([...rooms].filter(([room,cfg])=>cfg.enabled&&!paused.has(cfg)&&hub.matrixSenders(room).length).map(([,cfg])=>cfg.bot));
    for(const bot of bots)run(bot,()=>pollMatrix(bot));
  };
  const timer=setInterval(tick,tickMs);timer.unref();tick();
  return ()=>{stopped=true;clearInterval(timer);};
}