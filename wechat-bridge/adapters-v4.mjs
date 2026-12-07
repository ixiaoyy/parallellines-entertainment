import { randomUUID } from 'node:crypto';
import { json, matrixOrigin, tencentOrigin, wechatOrigin, wxClient, wxHeaders } from './bridge.mjs';

export function makeWechatV4(http=fetch) {
  return {
    client:cfg=>wxClient(cfg,http),
    async start(){
      const r=await json(wechatOrigin+'/ilink/bot/get_bot_qrcode?bot_type=3',
        {method:'POST',headers:wxHeaders(),body:'{"local_token_list":[]}'},10000,http);
      return {challenge:r.qrcode,content:r.qrcode_img_content,origin:wechatOrigin};
    },
    async status(qr,code){
      const url=new URL(tencentOrigin(qr.origin)+'/ilink/bot/get_qrcode_status');
      url.searchParams.set('qrcode',qr.challenge);
      if(code)url.searchParams.set('verify_code',code);
      const r=await json(url,{headers:wxHeaders(undefined,false)},35000,http);
      if(r.status==='confirmed')return {status:'confirmed',credentials:{
        owner:r.ilink_user_id,bot:r.ilink_bot_id,token:r.bot_token,origin:tencentOrigin(r.baseurl||qr.origin)}};
      if(r.status==='scaned_but_redirect'){
        qr.origin=tencentOrigin('https://'+r.redirect_host);
        return {status:'scanned'};
      }
      if(r.status==='scaned')return {status:'scanned'};
      if(r.status==='binded_redirect')return {status:'already_bound'};
      if(String(r.status).startsWith('need_verifycode'))return {status:'verify'};
      return {status:r.status==='wait'?'wait':'expired'};
    }
  };
}

// 单行标识清除控制字符，不让昵称或房间名伪造换行；正文不截断。
const displayLine=value=>[...(typeof value==='string'
  ?value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim():'')].slice(0,100).join('');
const memberName=(member,user)=>displayLine(member.displayname===user?'':member.displayname)||user.slice(1,user.indexOf(':'));

export function makeMatrixV4(rooms,http=fetch,selfService,crypto,logger=()=>{}) {
  const api=matrixOrigin+'/_matrix/client/v3', enc=encodeURIComponent;
  const request=(token,path,options={},ms=8000)=>json(api+path,{...options,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},ms,http);
  let rolesCache;
  const rolesPath=matrixOrigin+'/_synapse/client/tavern-flux/v1/roles';
  // 复用 Synapse 的角色目录。缓存短时复用，发送者不能靠名字或客户端传参冒充 AI。
  async function aiRoles(token){
    if(rolesCache?.until>Date.now())return rolesCache.load;
    const entry={until:Date.now()+60000};
    entry.load=json(rolesPath,{method:'POST',headers:{Authorization:'Bearer '+token,
      Origin:'https://tavern.pingxingxian.space','Content-Type':'application/json'},body:'{}'},8000,http,64*1024)
      .then(value=>{
        if(!Array.isArray(value.roles)||value.roles.length>32)throw Error('INVALID_TAVERN_ROLE_CATALOG');
        const roles=new Map();
        for(const role of value.roles){
          if(!/^@bot_[a-z0-9_-]{1,96}:matrix\.pingxingxian\.space$/.test(role?.mxid)||
            typeof role.name!=='string'||!role.name.trim()||roles.has(role.mxid))throw Error('INVALID_TAVERN_ROLE_CATALOG');
          roles.set(role.mxid,role.name);
        }
        return roles;
      }).catch(error=>{
        // 旧 Synapse 若未提供角色目录，只返回普通成员，不自行信任其他账号。
        if(error.status===404)return new Map();
        entry.until=Date.now()+5000;
        logger('MATRIX_AI_DIRECTORY_UNAVAILABLE');
        throw error;
      });
    rolesCache=entry;
    return entry.load;
  }
  const state=(cfg,room,type,sk='',query='')=>request(cfg.token,'/rooms/'+enc(room)+'/state/'+type+'/'+enc(sk)+query);
  // 由服务端核对建房人和当前成员身份，不依赖浏览器角色或房间访问设置。
  async function ownerState(token,room,user){
    if(!selfService||user===selfService.bot)return null;
    const cfg={token};
    try {
      const [create,member]=await Promise.all([
        state(cfg,room,'m.room.create','','?format=event'),state(cfg,room,'m.room.member',user)
      ]);
      if(create.sender!==user||create.content?.type==='m.space'||member.membership!=='join')return null;
      return {algorithm:await encryption(cfg,room)};
    } catch(e){if([401,403,404].includes(e.status))return null;throw e;}
  }
  async function encryption(cfg,room){
    try {return (await state(cfg,room,'m.room.encryption')).algorithm||'unsupported';}
    catch(e){if(e.status===404)return null;throw e;}
  }
  const canEncrypt=algorithm=>algorithm==='m.megolm.v1.aes-sha2'&&!!crypto;
  // 缺钥匙或设备不可用时拒绝转发，但保留房主关闭入口。
  const missingKeys=new Set();
  async function roomMode(room,cfg=rooms.get(room)){
    if(!cfg||cfg.enabled!==true)return null;
    try{
      const [who,bridge,algorithm]=await Promise.all([
        request(cfg.token,'/account/whoami'),state(cfg,room,'m.room.member',cfg.bot),encryption(cfg,room)
      ]);
      if(who.user_id!==cfg.bot||bridge.membership!=='join'||(algorithm&&!canEncrypt(algorithm)))return null;
      if(algorithm){
        try{await crypto.ready(cfg);}
        catch{if(rooms.get(room)===cfg)missingKeys.add(room);return null;}
      }
      if(rooms.get(room)!==cfg)return null;
      return algorithm?'encrypted':'plain';
    }catch(e){if([401,403,404].includes(e.status))return null;throw e;}
  }
  // 零代表旧版已开启的房间；关闭后返回 null，供扫码、轮询和分发同时停用。
  function roomSince(room){
    const cfg=rooms.get(room);
    return cfg?.enabled===true?(cfg.since??0):null;
  }
  // 广域转发是房主另一次明确开通，旧房间不会因升级而扩大范围。
  function saveRoom(room,cfg){
    const next=new Map(rooms).set(room,cfg);
    selfService.repository.save([...next].flatMap(([id,r])=>
      r.selfManaged&&!r.enabled||r.since===undefined?[]:[{room:id,enabled:r.enabled,since:r.since,...(r.wideSince!==undefined?{wideSince:r.wideSince}:{})}]));
  }
  async function sendMatrix(room,cfg,mode,id,content){
    const payload=mode==='encrypted'?await crypto.encode(cfg,room,content):content;
    if(rooms.get(room)!==cfg)throw Error('ROOM_NOT_ALLOWED');
    const type=mode==='encrypted'?'m.room.encrypted':'m.room.message';
    const result=await request(cfg.token,'/rooms/'+enc(room)+'/send/'+type+'/'+enc(id),
      {method:'PUT',body:JSON.stringify(payload)});
    if(typeof result.event_id!=='string'||!result.event_id.startsWith('$'))throw Error('No Matrix event ID');
  }
  let changing=false, lastOpened=0;
  return {
    roomSince,
    wideSince:room=>rooms.get(room)?.wideSince,
    ...(selfService?{
      async roomSettings(token,room,user){
        const owner=await ownerState(token,room,user);
        return {enabled:roomSince(room)!==null,canConfigure:!!owner,...(rooms.get(room)?.wideSince!==undefined?{wide:true}:{}),encrypted:!!owner?.algorithm&&!canEncrypt(owner.algorithm),
          ...(missingKeys.has(room)?{waitingForKeys:true}:{})};
      },
      async setWide(token,room,user,enabled){
        if(changing)return 'ROOM_SETUP_BUSY';
        changing=true;
        try{
          const owner=await ownerState(token,room,user), cfg=rooms.get(room);
          if(!owner||!cfg?.enabled)return 'ROOM_NOT_ALLOWED';
          if(enabled===(cfg.wideSince!==undefined))return null;
          if(enabled){
            const mode=await roomMode(room,cfg);
            if(!mode||mode!==(owner.algorithm?'encrypted':'plain'))return 'ROOM_NOT_ALLOWED';
            // 通知成功后才扩大范围；加密房间的提示也走加密发送。
            await sendMatrix(room,cfg,mode,'wechat-scope-'+randomUUID(),{msgtype:'m.notice',
              body:'本房间已允许将新文字消息转发至已绑定成员的微信。不会转发历史消息。'});
            const fresh=await ownerState(token,room,user);
            if(!fresh||fresh.algorithm!==owner.algorithm)return 'ROOM_NOT_ALLOWED';
          }
          const next={...cfg,since:cfg.since??0,wideSince:enabled?Math.max(Date.now(),cfg.since??0,(cfg.wideSince??0)+1):undefined};
          saveRoom(room,next);
          rooms.set(room,next);
          return null;
        }finally{changing=false;}
      },
      async setRoom(token,room,user,enabled){
        if(changing)return 'ROOM_SETUP_BUSY';
        changing=true;
        try {
          const owner=await ownerState(token,room,user);
          if(!owner)return 'ROOM_NOT_ALLOWED';
          if(enabled&&owner.algorithm&&!canEncrypt(owner.algorithm))return 'ROOM_ENCRYPTED';
          const old=rooms.get(room);
          if(!enabled&&old?.enabled!==true)return null;
          if(enabled&&old?.enabled&&await roomMode(room,old))return null;
          const count=[...rooms.values()].filter(cfg=>cfg.selfManaged&&cfg.enabled).length;
          if(enabled&&!old?.enabled&&(old?.selfManaged||!old)&&count>=selfService.maxRooms)return 'CAPACITY';
          const cfg={...(old??{bot:selfService.bot,token:selfService.token,selfManaged:true}),
            enabled,wideSince:undefined,since:enabled?Math.max(Date.now(),lastOpened+1,(old?.since??0)+1):(old.since??0)};
          if(enabled){
            const who=await request(cfg.token,'/account/whoami');
            if(who.user_id!==cfg.bot)return 'ROOM_SETUP_FAILED';
            if(owner.algorithm)await crypto.ready(cfg);
            const member=await state({token},room,'m.room.member',cfg.bot)
              .catch(e=>{if(e.status===404)return null;throw e;});
            if(member?.membership!=='join'){
              // 私有和公开房间都走房主邀请；外部邀请不能替代房主操作。
              if(member?.membership!=='invite')await request(token,'/rooms/'+enc(room)+'/invite',
                {method:'POST',body:JSON.stringify({user_id:cfg.bot})});
              await request(cfg.token,'/join/'+enc(room),{method:'POST',body:'{}'});
            }
            const fresh=await ownerState(token,room,user);
            const current=await state(cfg,room,'m.room.member',cfg.bot);
            if(!fresh||fresh.algorithm!==owner.algorithm||current.membership!=='join')return 'ROOM_NOT_ALLOWED';
          }
          // 只持久化开关与时间，不保存成员令牌；关闭的自助房间不占启用名额。
          saveRoom(room,cfg);
          missingKeys.delete(room);
          if(enabled)lastOpened=cfg.since;
          if(!enabled&&cfg.selfManaged)rooms.delete(room);
          else rooms.set(room,cfg);
          return null;
        } catch(e){
          if([400,401,403,404].includes(e.status))return 'ROOM_SETUP_FAILED';
          throw e;
        } finally {changing=false;}
      }
    }:{}),
    async whoami(token){
      try{return (await request(token,'/account/whoami')).user_id;}
      catch(e){if([401,403].includes(e.status))return null;throw e;}
    },
    isRoomBot:(room,sender)=>rooms.get(room)?.bot===sender && rooms.has(room),
    async permitted(room,user){
      const cfg=rooms.get(room);
      if(!cfg||user===cfg.bot||!await roomMode(room,cfg))return false;
      try{return (await state(cfg,room,'m.room.member',user)).membership==='join';}
      catch(e){if([401,403,404].includes(e.status))return false;throw e;}
    },
    async senderOptions(room,token,boundUsers,includeMember){
      const [roles,members]=await Promise.all([
        aiRoles(token),
        json(api+'/rooms/'+enc(room)+'/joined_members',{headers:{Authorization:'Bearer '+token}},8000,http,1024*1024)
      ]);
      if(!members.joined||typeof members.joined!=='object'||Array.isArray(members.joined)){
        throw Error('INVALID_MATRIX_ROOM_MEMBERS');
      }
      const membersInScope=includeMember?Object.keys(members.joined).filter(includeMember):boundUsers;
      return [...new Set([...membersInScope,...roles.keys()])].filter(id=>Object.hasOwn(members.joined,id))
        .map(id=>{
          const member=members.joined[id], role=roles.get(id);
          if(!member||typeof member!=='object')throw Error('INVALID_MATRIX_ROOM_MEMBER');
          return {id,name:role?displayLine(role):memberName({displayname:member.display_name},id),ai:!!role};
        });
    },
    async isAISender(room,user){
      const cfg=rooms.get(room);
      if(!cfg?.enabled)return false;
      // 目录故障不挡普通成员消息；本轮不转发无法确认的 AI。
      return aiRoles(cfg.token).then(roles=>roles.has(user),()=>false);
    },
    async replySender(room,id){
      const cfg=rooms.get(room);
      if(!cfg?.enabled)return null;
      // 只读同房被回复事件的发送者；不读取或转发其明文正文。
      const event=await request(cfg.token,'/rooms/'+enc(room)+'/event/'+enc(id))
        .catch(e=>{
          if(![403,404].includes(e.status))logger('MATRIX_REPLY_TARGET_UNAVAILABLE');
          return null;
        });
      return event?.event_id===id&&(!event.room_id||event.room_id===room)?event.sender:null;
    },
    async roomRouteName(room){
      const cfg=rooms.get(room);
      if(!cfg)return null;
      const value=await state(cfg,room,'m.room.name').catch(e=>{if(e.status===404)return {};throw e;});
      return rooms.get(room)===cfg?displayLine(value.name):null;
    },
    async messageNames(room,user){
      const cfg=rooms.get(room);
      if(!cfg?.enabled)throw Error('ROOM_NOT_ALLOWED');
      // 同一条转发只取一次房间名和作者昵称；未设置房间名时用短标识区分。
      const [name,member]=await Promise.all([
        state(cfg,room,'m.room.name').catch(e=>{if(e.status===404)return {};throw e;}),
        state(cfg,room,'m.room.member',user),
      ]);
      if(member.membership!=='join'||rooms.get(room)!==cfg)throw Error('ROOM_NOT_ALLOWED');
      return {roomName:displayLine(name.name)||'未命名房间',senderName:memberName(member,user)};
    },
    async send(room,item){
      const cfg=rooms.get(room);
      const mode=await roomMode(room,cfg);
      if(!mode)throw Error('ROOM_NOT_ALLOWED');
      // 展示绑定成员在当前房间的昵称；不公开微信内部标识，也不改变事件发送者。
      const member=await state(cfg,room,'m.room.member',item.author);
      if(member.membership!=='join'||rooms.get(room)!==cfg)throw Error('ROOM_NOT_ALLOWED');
      const name=memberName(member,item.author);
      const label=name+' · 来自微信';
      const html=text=>text.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
      const content={msgtype:'m.text',body:label+'\n'+item.body,format:'org.matrix.custom.html',
        formatted_body:'<strong>'+html(label)+'</strong><br>'+html(item.body).replace(/\r\n|[\r\n]/g,'<br>'),
        'space.pingxingxian.wechat':{author:item.author,body:item.body}};
      await sendMatrix(room,cfg,mode,item.id,content);
    },
    async decode(room,cfg,event,keysSynced=true){
      const mode=await roomMode(room,cfg);
      if(!mode)return null;
      if(mode==='plain')return event.type==='m.room.message'?event:null;
      if(event.type!=='m.room.encrypted')return null;
      if(!keysSynced){missingKeys.add(room);return null;}
      try {
        const clear=await crypto.decode(cfg,room,event);
        if(rooms.get(room)!==cfg)return null;
        if(clear)missingKeys.delete(room);
        return clear;
      }catch{
        if(rooms.get(room)===cfg)missingKeys.add(room);
        return null;
      }
    },
    async event(room,id){
      const cfg=rooms.get(room);
      if(!cfg||cfg.enabled!==true)return null;
      const raw=await request(cfg.token,'/rooms/'+enc(room)+'/event/'+enc(id));
      return this.decode(room,cfg,raw);
    },
    async sync(group,cursor){
      const cfg=group[0][1];
      const q=new URLSearchParams({timeout:cursor?'20000':'0',filter:JSON.stringify({presence:{types:[]},
        account_data:{types:[]},room:{rooms:group.map(([id])=>id),include_leave:false,ephemeral:{types:[]},
        timeline:{types:['m.room.message','m.room.encrypted'],limit:100},state:{types:[]},account_data:{types:[]}}})});
      if(cursor)q.set('since',cursor);
      const result=await request(cfg.token,'/sync?'+q,{},30000);
      // 必须先消费设备密钥，再处理同一次同步的加密消息。
      let keysSynced=true;
      if(crypto){
        try{await crypto.sync(cfg,result);}
        catch{keysSynced=false;}
      }
      return {...result,keysSynced};
    }
  };
}
