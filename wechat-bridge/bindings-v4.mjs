import { randomUUID, createHash } from 'node:crypto';
import { inboundText, tencentOrigin, wxRespond } from './bridge.mjs';

const key = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const normal = x => typeof x === 'string' && x.trim() && [...x].length <= 500;
const roomId = x => typeof x === 'string' && /^![a-zA-Z0-9._~=-]+(?::(?:matrix\.)?pingxingxian\.space)?$/.test(x);
const matrixId = x => typeof x === 'string' && /^@[a-z0-9._=\-/]{1,100}:(?:matrix\.)?pingxingxian\.space$/.test(x);
const validMode = mode => ['all','mentions','selected'].includes(mode);
const maxSenders=24;
const validFilters=filters=>filters&&Object.keys(filters).length===2&&
  typeof filters.skipOtherMentions==='boolean'&&Array.isArray(filters.senderIds)&&
  filters.senderIds.length<=maxSenders&&filters.senderIds.every(matrixId)&&
  new Set(filters.senderIds).size===filters.senderIds.length;
const selects=(b,user)=>b.receiveMode==='selected'&&b.filters?.senderIds.includes(user);
const eventId=value=>typeof value==='string'&&value.startsWith('$')&&value.length<=255;
const validCred = x => x && [x.owner,x.bot,x.token].every(y => typeof y === 'string' && y.length>0 && y.length<4096);
export class BindingError extends Error {
  constructor(code){ super(code); this.code=code; }
}
const fail = x => { throw new BindingError(x); };
export function makeBindings({matrix, wechat, now=Date.now, newId=randomUUID, max=128, repository}) {
  const byUser=new Map(), byBot=new Map(), byToken=new Map(), byOwner=new Map(), byRoom=new Map();
  const binding=(user,room)=>byUser.get(user)?.get(room);
  // 微信账号允许为同一 Tavern 账号绑定多间房，但同一个机器人或令牌只能路由到一间房。
  const occupied=(user,auth)=>{
    const owner=byOwner.get(auth.owner);
    return byBot.has(auth.bot)||byToken.has(auth.token)||!!owner&&owner.user!==user;
  };
  function target(user,room){
    if(room!==undefined&&!roomId(room))fail('ROOM_REQUIRED');
    const matches=byUser.get(user);
    if(room!==undefined)return matches?.get(room);
    if(matches?.size>1)fail('ROOM_REQUIRED');
    return matches?.values().next().value;
  }
  const sessions=new Map(), starting=new Map(), sent=new Map(), locks=new Set();
  for(const row of repository?.load()??[]){
    if(!matrixId(row.user)||!roomId(row.room)||!Number.isSafeInteger(row.since)||!validCred(row.wechat)||
      binding(row.user,row.room)||occupied(row.user,row.wechat)||
      (row.filters!==undefined&&!validFilters(row.filters))||(row.receiveMode==='selected'&&!row.filters))fail('INVALID_BINDING_STORE');
    insert({...row,receiveMode:validMode(row.receiveMode)?row.receiveMode:'all',syncOwn:row.syncOwn===true,wechat:{...row.wechat,origin:tencentOrigin(row.wechat.origin)},context:null,pending:new Map(),lease:randomUUID()});
  }
  function insert(b){
    if(!byUser.has(b.user))byUser.set(b.user,new Map());
    byUser.get(b.user).set(b.room,b);
    byBot.set(b.wechat.bot,b);byToken.set(b.wechat.token,b);
    if(!byOwner.has(b.wechat.owner))byOwner.set(b.wechat.owner,{user:b.user,bindings:new Set()});
    byOwner.get(b.wechat.owner).bindings.add(b);
    if(!byRoom.has(b.room))byRoom.set(b.room,new Set());
    byRoom.get(b.room).add(b);
  }
  function persist(add,remove){
    repository?.save([...byBot.values()].filter(b=>b!==remove).concat(add?[add]:[])
      .map(({user,room,since,wechat,receiveMode,syncOwn,filters})=>({user,room,since,wechat,receiveMode,syncOwn,filters})));
  }
  function has(b){return binding(b.user,b.room)===b;}
  function view(b){return b && {room:b.room,boundAt:b.since,receiveMode:b.receiveMode,syncOwn:b.syncOwn,
    ...(b.filters?{filters:b.filters}:{})};}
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
    const current=binding(user,room);
    return {allowed,binding:view(current)??null,
      ...(!current&&byUser.has(user)?{hasOtherBinding:true}:{}),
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
  async function begin(token,room,consent,receiveMode='mentions',syncOwn=false,independent=false){
    const user=await actor(token);
    if(consent!==true)fail('CONSENT_REQUIRED');
    if(!validMode(receiveMode)||receiveMode==='selected'||typeof syncOwn!=='boolean')fail('BAD_PREFERENCE');
    clearExpired();
    if(binding(user,room))fail('ALREADY_BOUND');
    // 老页面没有逐房提示，刷新前不允许它发起第二间房的微信授权。
    if(byUser.has(user)&&independent!==true)fail('ROOM_REQUIRED');
    if(starting.has(user)||sessions.has(user))fail('SCAN_IN_PROGRESS');
    if(sessions.size+starting.size+byBot.size>=max)fail('CAPACITY');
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
      if(result.status==='already_bound'){sessions.delete(user);fail('WECHAT_BOT_REUSED');}
      if(result.status!=='confirmed'){sessions.delete(user);fail('SCAN_EXPIRED');}
      const c=result.credentials;
      if(!validCred(c))fail('BAD_AUTHORIZATION');
      const origin=tencentOrigin(c.origin);
      await permitted(s.room,user);
      if(sessions.get(user)!==s||s.until<=now()||s.opened!==roomSince(s.room))fail('SCAN_EXPIRED');
      if(binding(user,s.room)||(byOwner.has(c.owner)&&byOwner.get(c.owner).user!==user)){sessions.delete(user);fail('ALREADY_BOUND');}
      if(occupied(user,c)){sessions.delete(user);fail('WECHAT_BOT_REUSED');}
      const b={user,room:s.room,since:now(),receiveMode:s.receiveMode,syncOwn:s.syncOwn,wechat:{origin,token:c.token,bot:c.bot,owner:c.owner},context:null,pending:new Map(),lease:randomUUID()};
      persist(b);insert(b);sessions.delete(user);
      return {status:'confirmed',binding:view(b)};
    } finally { s.busy=false; }
  }
  // 选项只从请求者已绑定的当前房间取；不接受客户端传入房间、AI 类型或昵称。
  async function optionsFor(token,b){
    await permitted(b.room,b.user);
    const boundUsers=[...byRoom.get(b.room)??[]].filter(row=>row!==b).map(row=>row.user);
    const options=await matrix.senderOptions(b.room,token,boundUsers);
    if(!has(b))fail('NOT_BOUND');
    return options.filter(option=>option.id!==b.user);
  }
  async function senderOptions(token,room){
    const b=target(await actor(token),room);
    if(!b)fail('NOT_BOUND');
    return optionsFor(token,b);
  }
  async function preferences(token,receiveMode,syncOwn,filters,room){
    const user=await actor(token);
    if(!validMode(receiveMode)||typeof syncOwn!=='boolean'||(filters!==undefined&&!validFilters(filters)))fail('BAD_PREFERENCE');
    const b=target(user,room);
    if(!b)fail('NOT_BOUND');
    const previous=b.filters;
    const desired=filters??previous??{senderIds:[],skipOtherMentions:false};
    const added=desired.senderIds.filter(id=>!previous?.senderIds.includes(id));
    if(added.length){
      const options=await optionsFor(token,b);
      if(b.filters!==previous||added.some(id=>!options.some(option=>option.id===id)))fail('BAD_PREFERENCE');
    }
    // 老界面只提交范围和本人消息开关时，原筛选不丢；无筛选的绑定保持旧结构。
    const next=receiveMode==='selected'||desired.senderIds.length||desired.skipOtherMentions?desired:undefined;
    persist({...b,receiveMode,syncOwn,filters:next},b);
    b.receiveMode=receiveMode;b.syncOwn=syncOwn;b.filters=next;b.pending.clear();
    return {binding:view(b)};
  }
  async function cancel(token,id){
    const user=await actor(token);
    if(sessions.get(user)?.id===id)sessions.delete(user);
  }
  async function unlink(token,room){
    const user=await actor(token), b=target(user,room);
    // 不取消其它房间正在进行的扫码；旧客户端未传房间时只允许唯一的绑定。
    const affected=room??b?.room;
    if(!affected||sessions.get(user)?.room===affected)sessions.delete(user);
    if(!affected||starting.get(user)?.room===affected)starting.delete(user);
    if(!b)return;
    persist(null,b);
    const userRooms=byUser.get(user);
    userRooms.delete(b.room);
    if(!userRooms.size)byUser.delete(user);
    byBot.delete(b.wechat.bot);byToken.delete(b.wechat.token);
    const owner=byOwner.get(b.wechat.owner);
    owner.bindings.delete(b);
    if(!owner.bindings.size)byOwner.delete(b.wechat.owner);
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
      !eventId(e.event_id)||typeof e.content?.body!=='string'||e.unsigned?.redacted_because)return [];
    const relation=e.content['m.relates_to'];
    const reply=relation?.['m.in_reply_to']?.event_id;
    // 新筛选只处理普通回复；编辑和线程继续走原来的排除规则。
    if(relation&&(!eventId(reply)||relation.rel_type!==undefined))return [];
    if(!reply&&[...e.content.body].length>700)return [];
    const bridged=matrix.isRoomBot(room,e.sender);
    const mark=bridged&&e.content['space.pingxingxian.wechat'];
    const user=bridged?mark?.author:e.sender;
    const candidates=[...byRoom.get(room)].filter(b=>b.since<=e.origin_server_ts&&(!only||only===b));
    if(!candidates.length)return [];
    const author=binding(user,room);
    // AI 不是个人扫码绑定，只有本人选中且角色目录确认的房内账号才允许同步。
    const ai=!author&&!bridged&&candidates.some(b=>selects(b,user))&&!!await matrix.isAISender?.(room,user);
    if((!ai&&(!author||author.room!==room||author.since>e.origin_server_ts))||
      (e.content.msgtype!=='m.text'&&!(ai&&e.content.msgtype==='m.notice'))||
      !await matrix.permitted(room,user)||author&&!has(author))return [];
    let body=bridged?(mark?.body??e.content.body):e.content.body;
    if(body.length>(reply?4096:1400))return [];
    if(reply){
      // Matrix 回复可能包含旧消息的纯文本引用；微信只发本次新增文字。
      body=body.replace(/\r\n/g,'\n').replace(/^(?:>[^\n]*\n)+\n/,'');
    }
    if(!normal(body))return [];
    const mentions=e.content['m.mentions'];
    const mentioned=Array.isArray(mentions?.user_ids)?mentions.user_ids:[];
    const unclearMentions=mentions?.user_ids!==undefined&&!Array.isArray(mentions.user_ids);
    const replyTo=reply&&candidates.some(b=>b.receiveMode==='selected'&&b.filters?.skipOtherMentions&&(selects(b,user)||b===author&&b.syncOwn))
      ?await matrix.replySender(room,reply):null;
    const eligible=b=>{
      if(reply&&b.receiveMode!=='selected')return false;
      if(b.filters?.skipOtherMentions&&(unclearMentions||mentions?.room===true||mentioned.some(id=>id!==b.user)||(reply&&replyTo!==b.user)))return false;
      if(ai)return selects(b,user);
      if(b===author)return !bridged&&b.syncOwn;
      return b.receiveMode==='selected'?selects(b,user):b.receiveMode==='all'||mentioned.includes(b.user);
    };
    const targets=candidates.filter(eligible);
    const authorStillBound=()=>!author||has(author);
    let names;
    return Promise.allSettled(targets.map(async b=>{
      const id=key(['wx',b.wechat.bot,room,b.since,e.event_id]);
      if(sent.has(id)){b.pending.delete(e.event_id);return false;}
      if(!await matrix.permitted(room,b.user)||opened!==roomSince(room)||!has(b)||!authorStillBound()||!eligible(b))return false;
      if(matrix.event){
        b.pending.set(e.event_id,e.origin_server_ts);
        if(b.pending.size>20)b.pending.delete(b.pending.keys().next().value);
      }
      return sendOnce(id,async()=>{
        if(opened!==roomSince(room)||!has(b)||!authorStillBound()||!b.context||!eligible(b))return false;
        // 发到微信的首行仅标明来源，不附完整 Matrix 房间或用户 ID。
        const {roomName,senderName}=await (names??=matrix.messageNames(room,user));
        if(opened!==roomSince(room)||!has(b)||!authorStillBound()||!b.context||!eligible(b))return false;
        const roomCode=key(['room-label',room]).slice(0,6).toUpperCase();
        const ok=await wxRespond(wechat.client(b.wechat),b.wechat,{id:key([b.wechat.bot,room,e.event_id]),context:b.context},
          roomName+'（房间号 '+roomCode+'）· '+senderName+'\n'+body,'pingx-room-v4');
        if(ok)b.pending.delete(e.event_id);
        return ok;
      });
    }));
  }
  return {begin,confirm,cancel,unlink,eligibility,setRoom,preferences,senderOptions,fromWechat,fromMatrix,
    // 轮询候选包含选中的 AI；实际收发时还要重新核角色、在房状态和接收规则。
    matrixSenders:room=>[...new Set([...byRoom.get(room)??[]].flatMap(b=>
      [b.user,...(b.receiveMode==='selected'?b.filters?.senderIds??[]:[])]))],
    leases:()=>[...byBot.values()].map(b=>({lease:b.lease,credentials:{...b.wechat}})),
    hasLease:lease=>[...byBot.values()].some(b=>b.lease===lease),
    status:async (token,room)=>view(target(await actor(token),room))??null};
}