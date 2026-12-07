import { randomUUID, createHash } from 'node:crypto';
import { inboundText, tencentOrigin, wxRespond } from './bridge.mjs';

const key = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const normal = x => typeof x === 'string' && x.trim() && [...x].length <= 500;
const roomId = x => typeof x === 'string' && /^![a-zA-Z0-9._~=-]+(?::(?:matrix\.)?pingxingxian\.space)?$/.test(x);
const matrixId = x => typeof x === 'string' && /^@[a-z0-9._=\-/]{1,100}:(?:matrix\.)?pingxingxian\.space$/.test(x);
const validMode = mode => ['all','mentions'].includes(mode);
const validCred = x => x && [x.owner,x.bot,x.token].every(y => typeof y === 'string' && y.length>0 && y.length<4096);
export class BindingError extends Error {
  constructor(code){ super(code); this.code=code; }
}
const fail = x => { throw new BindingError(x); };
export function makeBindings({matrix, wechat, now=Date.now, newId=randomUUID, max=128, repository}) {
  const byUser=new Map(), byBot=new Map(), byOwner=new Map(), byRoom=new Map();
  const sessions=new Map(), starting=new Map(), sent=new Map(), locks=new Set();
  for(const row of repository?.load()??[]){
    if(!matrixId(row.user)||!roomId(row.room)||!Number.isSafeInteger(row.since)||!validCred(row.wechat)||
      byUser.has(row.user)||byBot.has(row.wechat.bot)||byOwner.has(row.wechat.owner))fail('INVALID_BINDING_STORE');
    insert({...row,receiveMode:validMode(row.receiveMode)?row.receiveMode:'all',syncOwn:row.syncOwn===true,wechat:{...row.wechat,origin:tencentOrigin(row.wechat.origin)},context:null,pending:new Map(),lease:randomUUID()});
  }
  function insert(b){
    byUser.set(b.user,b);byBot.set(b.wechat.bot,b);byOwner.set(b.wechat.owner,b);
    if(!byRoom.has(b.room))byRoom.set(b.room,new Set());
    byRoom.get(b.room).add(b);
  }
  function persist(add,remove){
    repository?.save([...byUser.values()].filter(b=>b!==remove).concat(add?[add]:[])
      .map(({user,room,since,wechat,receiveMode,syncOwn})=>({user,room,since,wechat,receiveMode,syncOwn})));
  }
  function has(b){return byUser.get(b.user)===b;}
  function view(b){return b && {room:b.room,boundAt:b.since,receiveMode:b.receiveMode,syncOwn:b.syncOwn};}
  async function actor(token){
    if(typeof token!=='string'||!token||token.length>4096) fail('SIGN_IN');
    const user=await matrix.whoami(token);
    if(!matrixId(user))fail('SIGN_IN');
    return user;
  }
  async function permitted(room,user){
    if(!roomId(room)||!await matrix.permitted(room,user))fail('ROOM_NOT_ALLOWED');
  }
  function clearExpired(){
    for(const [user,s] of sessions) if(s.until<=now())sessions.delete(user);
  }
  // 自助房间按最近开启时间收发；关闭或重新开启前的消息、扫码都不能继续。
  const roomSince=room=>matrix.roomSince?matrix.roomSince(room):0;
  async function roomView(token,room,user){
    const allowed=roomId(room)&&!!await matrix.permitted(room,user);
    return {allowed,binding:view(byUser.get(user))??null,
      ...(matrix.roomSettings&&roomId(room)?await matrix.roomSettings(token,room,user):{})};
  }
  async function eligibility(token,room){
    return roomView(token,room,await actor(token));
  }
  async function setRoom(token,room,enabled){
    const user=await actor(token);
    if(!roomId(room)||!matrix.setRoom||typeof enabled!=='boolean')fail('ROOM_NOT_ALLOWED');
    const error=await matrix.setRoom(token,room,user,enabled);
    if(error)fail(error);
    if(!enabled){
      for(const [user,s] of sessions)if(s.room===room)sessions.delete(user);
      for(const [user,s] of starting)if(s.room===room)starting.delete(user);
      for(const b of byRoom.get(room)??[])b.pending.clear();
    }
    return roomView(token,room,user);
  }
  async function begin(token,room,consent,receiveMode='mentions',syncOwn=false){
    const user=await actor(token);
    if(consent!==true)fail('CONSENT_REQUIRED');
    if(!validMode(receiveMode)||typeof syncOwn!=='boolean')fail('BAD_PREFERENCE');
    clearExpired();
    if(byUser.has(user))fail('ALREADY_BOUND');
    if(starting.has(user)||sessions.has(user))fail('SCAN_IN_PROGRESS');
    if(sessions.size+starting.size+byUser.size>=max)fail('CAPACITY');
    const reservation={room}; starting.set(user,reservation);
    try {
      await permitted(room,user);
      const opened=roomSince(room);
      const qr=await wechat.start();
      if(typeof qr.challenge!=='string'||!qr.challenge||typeof qr.content!=='string'||!qr.content)fail('BAD_QR');
      const s={id:newId(),room,opened,qr,receiveMode,syncOwn,until:now()+180000,busy:false};
      if(starting.get(user)!==reservation||opened===null||opened!==roomSince(room))fail('SCAN_CANCELLED');
      sessions.set(user,s);
      return {id:s.id,expires:s.until,qrContent:qr.content};
    } finally { if(starting.get(user)===reservation)starting.delete(user); }
  }
  async function confirm(token,id,code){
    const user=await actor(token);
    const s=sessions.get(user);
    if(!s||s.id!==id||s.until<=now()||s.opened!==roomSince(s.room))fail('SCAN_EXPIRED');
    if(code!==undefined&&(!/^\d{4,8}$/.test(code)||!s.needsCode))fail('BAD_CODE');
    if(s.busy)fail('SCAN_IN_PROGRESS');
    s.busy=true;
    try {
      await permitted(s.room,user);
      const result=await wechat.status(s.qr,code);
      if(sessions.get(user)!==s||s.until<=now()||s.opened!==roomSince(s.room))fail('SCAN_EXPIRED');
      if(result.status==='verify'){s.needsCode=true;return {status:'verify'};}
      if(['wait','scanned'].includes(result.status))return {status:result.status};
      if(result.status!=='confirmed'){sessions.delete(user);fail('SCAN_EXPIRED');}
      const c=result.credentials;
      if(!validCred(c))fail('BAD_AUTHORIZATION');
      const origin=tencentOrigin(c.origin);
      await permitted(s.room,user);
      if(sessions.get(user)!==s||s.until<=now()||s.opened!==roomSince(s.room))fail('SCAN_EXPIRED');
      if(byUser.has(user)||byBot.has(c.bot)||byOwner.has(c.owner)){sessions.delete(user);fail('ALREADY_BOUND');}
      const b={user,room:s.room,since:now(),receiveMode:s.receiveMode,syncOwn:s.syncOwn,wechat:{origin,token:c.token,bot:c.bot,owner:c.owner},context:null,pending:new Map(),lease:randomUUID()};
      persist(b);insert(b);sessions.delete(user);
      return {status:'confirmed',binding:view(b)};
    } finally { s.busy=false; }
  }
  async function preferences(token,receiveMode,syncOwn){
    const user=await actor(token);
    if(!validMode(receiveMode)||typeof syncOwn!=='boolean')fail('BAD_PREFERENCE');
    const b=byUser.get(user);
    if(!b)fail('NOT_BOUND');
    persist({...b,receiveMode,syncOwn},b);
    b.receiveMode=receiveMode;b.syncOwn=syncOwn;b.pending.clear();
    return {binding:view(b)};
  }
  async function cancel(token,id){
    const user=await actor(token);
    if(sessions.get(user)?.id===id)sessions.delete(user);
  }
  async function unlink(token){
    const user=await actor(token);
    sessions.delete(user); starting.delete(user);
    const b=byUser.get(user);
    if(!b)return;
    persist(null,b);
    byUser.delete(user);byBot.delete(b.wechat.bot);byOwner.delete(b.wechat.owner);
    const members=byRoom.get(b.room); members.delete(b);
    if(!members.size)byRoom.delete(b.room);
    b.context=null;b.pending.clear();
  }
  async function sendOnce(id,fn){
    if(locks.has(id)||sent.has(id))return false;
    locks.add(id);
    try {
      if(!await fn())return false;
      sent.set(id,now());
      if(sent.size>4096)sent.delete(sent.keys().next().value);
      return true;
    } finally { locks.delete(id); }
  }
  async function drain(b) {
    if(!b.context||!matrix.event)return;
    for(const [id,at] of b.pending) {
      if(!has(b))return;
      if(now()-at>86400000){b.pending.delete(id);continue;}
      let event;
      try{event=await matrix.event(b.room,id);}
      catch(e){if(e.status===404)b.pending.delete(id);continue;}
      if(event?.event_id!==id){b.pending.delete(id);continue;}
      await fromMatrix(b.room,event,b);
    }
  }
  async function fromWechat(bot,message){
    const b=byBot.get(bot);
    if(!b)return false;
    const opened=roomSince(b.room);
    if(opened===null)return false;
    const parsed=inboundText(message,b.wechat,Math.max(b.since,opened));
    if(!parsed||!normal(parsed.text))return false;
    if(!await matrix.permitted(b.room,b.user)||!has(b))return false;
    if(typeof parsed.context==='string'&&parsed.context.length>0&&parsed.context.length<8192)b.context=parsed.context;
    const dispatch=await sendOnce(key(['mx',b.room,parsed.id]),async()=>{
      if(!has(b)||opened!==roomSince(b.room))return false;
      await matrix.send(b.room,{id:parsed.id,body:parsed.text,author:b.user});
      return true;
    });
    await drain(b);
    return dispatch;
  }
  async function fromMatrix(room,e,only){
    const opened=roomSince(room);
    if(opened===null||!byRoom.has(room)||e?.type!=='m.room.message'||e.room_id!==undefined&&e.room_id!==room||
      !Number.isSafeInteger(e.origin_server_ts)||e.origin_server_ts<opened||e.origin_server_ts>now()+30000||
      typeof e.event_id!=='string'||!e.event_id.startsWith('$')||e.event_id.length>255||
      e.content?.msgtype!=='m.text'||typeof e.content.body!=='string'||[...e.content.body].length>700||e.content['m.relates_to']||e.unsigned?.redacted_because)return [];
    // Never accept a user-supplied bridge marker unless Matrix identifies our actual room bot.
    const bridged=matrix.isRoomBot(room,e.sender);
    const mark=bridged && e.content['space.pingxingxian.wechat'];
    const user=bridged?mark?.author:e.sender;
    const body=bridged?(mark?.body??e.content.body):e.content.body;
    if(!normal(body))return [];
    const author=byUser.get(user);
    if(!author||author.room!==room||author.since>e.origin_server_ts||
       !await matrix.permitted(room,user)||!has(author))return [];
    const mentions=e.content['m.mentions']?.user_ids;
    const eligible=b=>b===author?!bridged&&b.syncOwn:b.receiveMode==='all'||(Array.isArray(mentions)&&mentions.includes(b.user));
    const targets=[...byRoom.get(room)??[]].filter(b=>b.since<=e.origin_server_ts&&(!only||only===b)&&eligible(b));
    return Promise.allSettled(targets.map(async b=>{
      const id=key(['wx',b.wechat.bot,room,b.since,e.event_id]);
      if(sent.has(id)){b.pending.delete(e.event_id);return false;}
      if(!await matrix.permitted(room,b.user)||opened!==roomSince(room)||!has(b)||!has(author)||!eligible(b))return false;
      if(matrix.event){
        b.pending.set(e.event_id,e.origin_server_ts);
        if(b.pending.size>20)b.pending.delete(b.pending.keys().next().value);
      }
      return sendOnce(id,async()=>{
        if(opened!==roomSince(room)||!has(b)||!has(author)||!b.context||!eligible(b))return false;
        const ok=await wxRespond(wechat.client(b.wechat),b.wechat,{id:key([b.wechat.bot,room,e.event_id]),context:b.context},
          '[平行线] '+body,'pingx-room-v4');
        if(ok)b.pending.delete(e.event_id);
        return ok;
      });
    }));
  }
  return {begin,confirm,cancel,unlink,eligibility,setRoom,preferences,fromWechat,fromMatrix,
    matrixSenders:room=>[...byRoom.get(room)??[]].map(b=>b.user),
    leases:()=>[...byUser.values()].map(b=>({lease:b.lease,credentials:{...b.wechat}})),
    hasLease:lease=>[...byUser.values()].some(b=>b.lease===lease),
    status:async token=>view(byUser.get(await actor(token)))??null};
}