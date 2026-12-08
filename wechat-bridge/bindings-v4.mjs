import { randomUUID, createHash } from 'node:crypto';
import { inboundText, tencentOrigin, wxRespond } from './bridge.mjs';

const key = x => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const roomCode=room=>key(['room-label',room]).slice(0,6).toUpperCase();
const relayFrom=b=>Math.max(b.since,b.relayFrom??0);
const normalizeName=value=>value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
const validAlias=value=>typeof value==='string'&&/^[\p{L}\p{N}_-]{1,16}$/u.test(value);
const normal = x => typeof x === 'string' && x.trim() && [...x].length <= 500;
const roomId = x => typeof x === 'string' && /^![a-zA-Z0-9._~=-]+(?::(?:matrix\.)?pingxingxian\.space)?$/.test(x);
const matrixId = x => typeof x === 'string' && /^@[a-z0-9._=\-/]{1,100}:(?:matrix\.)?pingxingxian\.space$/.test(x);
// 房间扩展只覆盖普通 Tavern 成员；角色仍须单独选中，桥接账号不作为真人候选。
const roomHuman=id=>matrixId(id)&&!id.startsWith('@bot_')&&!id.startsWith('@wechat-bridge-');
const validMode = mode => ['all','mentions','selected'].includes(mode);
const maxSenders=24;
const validFilters=filters=>filters&&Object.keys(filters).length===2&&
  typeof filters.skipOtherMentions==='boolean'&&Array.isArray(filters.senderIds)&&
  filters.senderIds.length<=maxSenders&&filters.senderIds.every(matrixId)&&
  new Set(filters.senderIds).size===filters.senderIds.length;
const selects=(b,user)=>b.receiveMode==='selected'&&b.filters?.senderIds.includes(user);
const eventId=value=>typeof value==='string'&&value.startsWith('$')&&value.length<=255;
const validContext=value=>typeof value==='string'&&value.length>0&&value.length<8192;
const validCred = x => x && [x.owner,x.bot,x.token].every(y => typeof y === 'string' && y.length>0 && y.length<4096);
export class BindingError extends Error {
  constructor(code){ super(code); this.code=code; }
}
const fail = x => { throw new BindingError(x); };
export function makeBindings({matrix, wechat, now=Date.now, newId=randomUUID, max=128, repository, logger=()=>{}}) {
  const byUser=new Map(), byBot=new Map(), byToken=new Map(), byOwner=new Map(), byRoom=new Map();
  const binding=(user,room)=>byUser.get(user)?.get(room);
  const userBindings=user=>[...byUser.get(user)?.values()??[]];
  const connections=user=>new Set(userBindings(user).map(b=>b.connection));
  const allBindings=()=>[...byUser.values()].flatMap(rooms=>[...rooms.values()]);
  const newConnection=(user,wechat,context=null)=>({user,wechat,rooms:new Map(),lease:randomUUID(),context,rejected:false,contextDirty:false});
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
    if(!matrixId(row.user)||!roomId(row.room)||!Number.isSafeInteger(row.since)||binding(row.user,row.room)||(row.alias!==undefined&&!validAlias(row.alias))||
      (row.relayFrom!==undefined&&(!Number.isSafeInteger(row.relayFrom)||row.relayFrom<row.since))||
      (row.filters!==undefined&&!validFilters(row.filters))||(row.receiveMode==='selected'&&!row.filters))fail('INVALID_BINDING_STORE');
    let connection;
    // 旧记录每间各存一份授权；新记录让同一账号下的房间引用已验证的单一连接。
    if(row.wechatBot!==undefined){
      connection=byBot.get(row.wechatBot);
      if(row.wechat!==undefined||row.contextToken!==undefined||!connection||connection.user!==row.user)fail('INVALID_BINDING_STORE');
    }else{
      if(!validCred(row.wechat)||occupied(row.user,row.wechat)||
        (row.contextToken!==undefined&&!validContext(row.contextToken)))fail('INVALID_BINDING_STORE');
      connection=newConnection(row.user,{...row.wechat,origin:tencentOrigin(row.wechat.origin)},row.contextToken??null);
    }
    const {user,room,since,relayFrom,filters,alias}=row;
    insert({user,room,since,relayFrom,filters,alias,connection,receiveMode:validMode(row.receiveMode)?row.receiveMode:'all',
      syncOwn:row.syncOwn===true,pending:new Map()});
  }
  function insert(b){
    const c=b.connection, auth=c.wechat;
    if(!byBot.has(auth.bot)){
      byBot.set(auth.bot,c);byToken.set(auth.token,c);
      if(!byOwner.has(auth.owner))byOwner.set(auth.owner,{user:c.user,connections:new Set()});
      byOwner.get(auth.owner).connections.add(c);
    }
    if(!byUser.has(b.user))byUser.set(b.user,new Map());
    byUser.get(b.user).set(b.room,b);
    c.rooms.set(b.room,b);
    if(!byRoom.has(b.room))byRoom.set(b.room,new Set());
    byRoom.get(b.room).add(b);
  }
  function forget(b){
    const userRooms=byUser.get(b.user);
    userRooms.delete(b.room);
    if(!userRooms.size)byUser.delete(b.user);
    const members=byRoom.get(b.room);members.delete(b);
    if(!members.size)byRoom.delete(b.room);
    const c=b.connection;
    c.rooms.delete(b.room);
    if(!c.rooms.size){
      const auth=c.wechat, owner=byOwner.get(auth.owner);
      byBot.delete(auth.bot);byToken.delete(auth.token);
      owner.connections.delete(c);
      if(!owner.connections.size)byOwner.delete(auth.owner);
      c.context=null;
    }
    b.pending.clear();
  }
  function persist(added=[],removed=[]){
    const written=new Set(), discard=new Set(removed);
    repository?.save(allBindings().filter(b=>!discard.has(b)).concat(added)
      .map(({user,room,since,relayFrom,receiveMode,syncOwn,filters,alias,connection})=>{
        const auth=connection.wechat;
        const credential=written.has(connection)?{wechatBot:auth.bot}:
          {wechat:auth,...(connection.context?{contextToken:connection.context}:{})};
        written.add(connection);
        return {user,room,since,relayFrom,receiveMode,syncOwn,filters,alias,...credential};
      }));
  }
  // 上下文按微信助手存入原有加密文件；写盘失败只影响重启恢复，不拦住本次私聊。
  function rememberContext(connection,value){
    connection.rejected=false;
    if(connection.context===value&&!connection.contextDirty)return;
    connection.context=value;
    try{persist();connection.contextDirty=false;}
    catch{connection.contextDirty=true;logger('WECHAT_CONTEXT_SAVE_FAILED');}
  }
  function has(b){return binding(b.user,b.room)===b;}
  function view(b){return b && {room:b.room,boundAt:b.since,receiveMode:b.receiveMode,syncOwn:b.syncOwn,
    ...(b.filters?{filters:b.filters}:{}),...(b.alias?{alias:b.alias}:{})};}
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
  function connectionOptions(user,current){
    const count=connections(user).size;
    return {
      ...(!current&&count===1?{canReuseWechat:true}:{}),
      ...(count>1?{needsUnification:true}:{}),
    };
  }
  async function roomView(token,room,user){
    const allowed=roomId(room)&&!!await matrix.permitted(room,user);
    const current=binding(user,room);
    return {allowed,binding:view(current)??null,...connectionOptions(user,current),
      ...(current&&current.connection.rooms.size>1?{roomCode:roomCode(room)}:{}),
      ...(current&&!current.connection.context?{needsWechatMessage:true}:{}),
      ...(current?.connection.rejected?{wechatDeliveryRejected:true}:{}),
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
  async function setWide(token,room,enabled){
    const user=await actor(token);
    if(!roomId(room)||typeof enabled!=='boolean'||!matrix.setWide)fail('ROOM_NOT_ALLOWED');
    const error=await matrix.setWide(token,room,user,enabled);
    if(error)fail(error);
    return roomView(token,room,user);
  }
  async function begin(token,room,consent,receiveMode='mentions',syncOwn=false){
    const user=await actor(token);
    if(consent!==true)fail('CONSENT_REQUIRED');
    if(!validMode(receiveMode)||receiveMode==='selected'||typeof syncOwn!=='boolean')fail('BAD_PREFERENCE');
    clearExpired();
    if(binding(user,room))fail('ALREADY_BOUND');
    if(byUser.has(user))fail('WECHAT_ALREADY_CONNECTED');
    if(starting.has(user)||sessions.has(user))fail('SCAN_IN_PROGRESS');
    if(sessions.size+starting.size+allBindings().length>=max)fail('CAPACITY');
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
      if(byUser.has(user)||(byOwner.has(c.owner)&&byOwner.get(c.owner).user!==user)){sessions.delete(user);fail('ALREADY_BOUND');}
      if(occupied(user,c)){sessions.delete(user);fail('WECHAT_BOT_REUSED');}
      const connection=newConnection(user,{origin,token:c.token,bot:c.bot,owner:c.owner});
      const b={user,room:s.room,since:now(),receiveMode:s.receiveMode,syncOwn:s.syncOwn,connection,pending:new Map()};
      persist([b]);insert(b);sessions.delete(user);
      return {status:'confirmed',binding:view(b)};
    } finally { s.busy=false; }
  }
  async function attach(token,room,consent){
    const user=await actor(token);
    if(consent!==true)fail('CONSENT_REQUIRED');
    await permitted(room,user);
    if(roomSince(room)===null)fail('ROOM_NOT_ALLOWED');
    if(binding(user,room))return roomView(token,room,user);
    const existing=connections(user);
    if(existing.size!==1)fail(existing.size?'WECHAT_CHOICE_REQUIRED':'NOT_BOUND');
    if(sessions.size+starting.size+allBindings().length>=max)fail('CAPACITY');
    const connection=existing.values().next().value;
    const b={user,room,since:now(),receiveMode:'mentions',syncOwn:false,connection,pending:new Map()};
    persist([b]);insert(b);
    return roomView(token,room,user);
  }
  async function unify(token,room,consent){
    const user=await actor(token);
    if(consent!==true)fail('CONSENT_REQUIRED');
    await permitted(room,user);
    if(roomSince(room)===null)fail('ROOM_NOT_ALLOWED');
    const selected=binding(user,room);
    if(!selected)fail('NOT_BOUND');
    const connection=selected.connection;
    const moved=userBindings(user).filter(b=>b.connection!==connection);
    if(!moved.length)return roomView(token,room,user);
    // 只移动本人已有的房间绑定，保留各房间偏好；不把旧助手的未发消息转给新助手。
    const next=moved.map(b=>({...b,connection,relayFrom:Math.max(b.since,now()),pending:new Map()}));
    persist(next,moved);
    for(const b of moved)forget(b);
    for(const b of next)insert(b);
    return roomView(token,room,user);
  }
  // 选项只从请求者已绑定的当前房间取；不接受客户端传入房间、AI 类型或昵称。
  async function optionsFor(token,b){
    await permitted(b.room,b.user);
    const boundUsers=[...byRoom.get(b.room)??[]].filter(row=>row!==b).map(row=>row.user);
    const options=await matrix.senderOptions(b.room,token,boundUsers,matrix.wideSince?.(b.room)!==undefined?roomHuman:undefined);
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
    persist([{...b,receiveMode,syncOwn,filters:next}],[b]);
    b.receiveMode=receiveMode;b.syncOwn=syncOwn;b.filters=next;b.pending.clear();
    return {binding:view(b)};
  }
  // 别名属于本人在这一间房的绑定，不修改 Matrix 房间名，也不影响其他成员。
  async function setAlias(token,room,value){
    const user=await actor(token);
    if(!roomId(room))fail('ROOM_REQUIRED');
    const b=binding(user,room);
    if(!b)fail('NOT_BOUND');
    if(typeof value!=='string')fail('BAD_ALIAS');
    const alias=value.normalize('NFKC').trim();
    if(alias&&!validAlias(alias))fail('BAD_ALIAS');
    if(alias&&userBindings(user).some(row=>row!==b&&row.alias&&normalizeName(row.alias)===normalizeName(alias))){
      fail('ALIAS_TAKEN');
    }
    const next=alias||undefined;
    persist([{...b,alias:next}],[b]);
    b.alias=next;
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
    if(b){
      persist([],[b]);
      forget(b);
    }
    return {binding:null,...connectionOptions(user)};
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
    if(!b.connection.context||!matrix.event)return;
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
  // 匹配消息开头完整的「房间名或别名 + 空白」，同名或前缀重叠时拒绝猜测。
  async function namedRoutes(rooms,body){
    const prefixes=new Map();
    for(const separator of body.matchAll(/\s+/gu)){
      if(separator.index>100)break;
      const name=normalizeName(body.slice(0,separator.index));
      prefixes.set(name,body.slice(separator.index+separator[0].length).trim());
    }
    if(!prefixes.size)return [];
    const possible=[];
    for(let i=0;i<rooms.length;i+=8){
      const names=await Promise.all(rooms.slice(i,i+8).map(async b=>{
        const name=await matrix.roomRouteName(b.room);
        if(name===null)throw Error('ROOM_NAME_UNAVAILABLE');
        const labels=[name,b.alias].filter(Boolean).map(normalizeName);
        const matched=[...new Set(labels)].filter(label=>prefixes.has(label)).sort((a,b)=>b.length-a.length);
        return matched.length?{b,body:prefixes.get(matched[0])}:null;
      }));
      possible.push(...names.filter(Boolean));
    }
    return possible;
  }
  async function fromWechat(bot,message){
    const connection=byBot.get(bot);
    if(!connection)return false;
    const rooms=[...connection.rooms.values()];
    const parsed=inboundText(message,connection.wechat,Math.min(...rooms.map(relayFrom)));
    if(!parsed)return false;
    // 同一助手连多间房时，每条消息都要明确指明去向；关闭某房也不会把消息改发另一房。
    const prefix=/^#([0-9a-f]{6})(?:\s+|$)/i.exec(parsed.text);
    const aliases=rooms.map(b=>b.alias);
    let routes, namesAvailable=true;
    try{
      routes=prefix?rooms.filter(b=>roomCode(b.room)===prefix[1].toUpperCase())
        .map(b=>({b,body:parsed.text.slice(prefix[0].length).trim()})):await namedRoutes(rooms,parsed.text);
    }catch{
      // 房间名查不到时不能猜；发送方可用不依赖房间名的短房间号。
      routes=[];
      namesAvailable=false;
    }
    if(namesAvailable&&!prefix&&routes.length===0&&rooms.length===1)routes=[{b:rooms[0],body:parsed.text}];
    if(rooms.length!==connection.rooms.size||rooms.some((b,i)=>connection.rooms.get(b.room)!==b||b.alias!==aliases[i]))return false;
    const body=routes[0]?.body;
    const matches=routes.map(route=>route.b);
    if(matches.length!==1||(prefix&&!body)){
      if(!rooms.some(b=>roomSince(b.room)!==null))return false;
      const hint=prefix&&!body&&matches.length===1?'请在房间号后写上要发送的消息。':
        !namesAvailable?'暂时无法确认房间名，这条没发出。请用 #房间号 再试。':
          rooms.length===1?'房间号不匹配，这条没发出。现在只绑定了一间房，可以直接发送正文。':
          '这条没发出。请在消息开头写房间名或别名，空格后再写正文。重名时可用 #房间号。';
      await sendOnce(key(['route-hint',parsed.id]),()=>byBot.get(bot)===connection&&
        wxRespond(wechat.client(connection.wechat),connection.wechat,{id:parsed.id,context:parsed.context},hint,'pingx-route-v4'));
      return false;
    }
    const b=matches[0], opened=roomSince(b.room);
    if(opened===null||message.create_time_ms<Math.max(relayFrom(b),opened)||!normal(body))return false;
    if(!await matrix.permitted(b.room,b.user)||!has(b))return false;
    // context_token 只在同一个微信助手会话内复用，不跨账号或跨旧助手。
    if(validContext(parsed.context))rememberContext(connection,parsed.context);
    const dispatch=await sendOnce(key(['mx',b.room,parsed.id]),async()=>{
      if(!has(b)||opened!==roomSince(b.room))return false;
      await matrix.send(b.room,{id:parsed.id,body,author:b.user});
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
    const candidates=[...byRoom.get(room)].filter(b=>relayFrom(b)<=e.origin_server_ts&&(!only||only===b));
    if(!candidates.length)return [];
    const author=binding(user,room);
    const wide=matrix.wideSince?.(room);
    const roomAuthor=!author&&!bridged&&wide!==undefined&&e.origin_server_ts>=wide&&roomHuman(user);
    // AI 不是个人扫码绑定，只有本人选中且角色目录确认的房内账号才允许同步。
    const ai=!author&&!roomAuthor&&!bridged&&candidates.some(b=>selects(b,user))&&!!await matrix.isAISender?.(room,user);
    if((!ai&&!roomAuthor&&(!author||author.room!==room||author.since>e.origin_server_ts))||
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
    const authorStillBound=()=>roomAuthor?matrix.wideSince?.(room)===wide:!author||has(author);
    let names;
    return Promise.allSettled(targets.map(async b=>{
      const id=key(['wx',b.connection.wechat.bot,room,b.since,e.event_id]);
      if(sent.has(id)){b.pending.delete(e.event_id);return false;}
      if(!await matrix.permitted(room,b.user)||opened!==roomSince(room)||!has(b)||!authorStillBound()||!eligible(b))return false;
      if(matrix.event){
        b.pending.set(e.event_id,e.origin_server_ts);
        if(b.pending.size>20)b.pending.delete(b.pending.keys().next().value);
      }
      return sendOnce(id,async()=>{
        if(opened!==roomSince(room)||!has(b)||!authorStillBound()||!b.connection.context||!eligible(b))return false;
        // 发到微信的首行仅标明来源，不附完整 Matrix 房间或用户 ID。
        const {roomName,senderName}=await (names??=matrix.messageNames(room,user));
        if(opened!==roomSince(room)||!has(b)||!authorStillBound()||!b.connection.context||!eligible(b))return false;
        const c=b.connection, context=c.context;
        let ok;
        try{
          ok=await wxRespond(wechat.client(c.wechat),c.wechat,{id:key([c.wechat.bot,room,e.event_id]),context},
            roomName+'（房间号 '+roomCode(room)+'）· '+senderName+'\n'+body,'pingx-room-v4');
        }catch(error){
          if(c.context===context&&byBot.get(c.wechat.bot)===c){
            if(error.contextRejected)rememberContext(c,null);
            // 微信的通用准备失败不等于凭证过期，提示恢复动作但不删除原会话。
            else if(error.code===-2)c.rejected=true;
          }
          throw error;
        }
        if(ok){
          if(c.context===context)c.rejected=false;
          b.pending.delete(e.event_id);
        }
        return ok;
      });
    }));
  }
  return {begin,confirm,attach,unify,cancel,unlink,eligibility,setRoom,setWide,roomHuman,preferences,setAlias,senderOptions,fromWechat,fromMatrix,
    // 轮询候选包含选中的 AI；实际收发时还要重新核角色、在房状态和接收规则。
    matrixSenders:room=>[...new Set([...byRoom.get(room)??[]].flatMap(b=>
      [b.user,...(b.receiveMode==='selected'?b.filters?.senderIds??[]:[])]))],
    leases:()=>[...byBot.values()].map(b=>({lease:b.lease,credentials:{...b.wechat}})),
    hasLease:lease=>[...byBot.values()].some(b=>b.lease===lease),
    status:async (token,room)=>view(target(await actor(token),room))??null};
}