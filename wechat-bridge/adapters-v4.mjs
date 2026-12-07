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
      if(String(r.status).startsWith('need_verifycode'))return {status:'verify'};
      return {status:r.status==='wait'?'wait':'expired'};
    }
  };
}

export function makeMatrixV4(rooms,http=fetch,selfService,crypto) {
  const api=matrixOrigin+'/_matrix/client/v3', enc=encodeURIComponent;
  const request=(token,path,options={},ms=8000)=>json(api+path,{...options,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},ms,http);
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
  let changing=false, lastOpened=0;
  return {
    roomSince,
    ...(selfService?{
      async roomSettings(token,room,user){
        const owner=await ownerState(token,room,user);
        return {enabled:roomSince(room)!==null,canConfigure:!!owner,encrypted:!!owner?.algorithm&&!canEncrypt(owner.algorithm),
          ...(missingKeys.has(room)?{waitingForKeys:true}:{})};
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
            enabled,since:enabled?Math.max(Date.now(),lastOpened+1,(old?.since??0)+1):(old.since??0)};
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
          const next=new Map(rooms).set(room,cfg);
          selfService.repository.save([...next].flatMap(([id,r])=>r.selfManaged
            ?r.enabled?[{room:id,enabled:true,since:r.since??0}]:[]
            :r.since!==undefined?[{room:id,enabled:r.enabled,since:r.since}]:[]));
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
    async send(room,item){
      const cfg=rooms.get(room);
      const mode=await roomMode(room,cfg);
      if(!mode)throw Error('ROOM_NOT_ALLOWED');
      // 展示绑定成员在当前房间的昵称；不公开微信内部标识，也不改变事件发送者。
      const member=await state(cfg,room,'m.room.member',item.author);
      if(member.membership!=='join'||rooms.get(room)!==cfg)throw Error('ROOM_NOT_ALLOWED');
      const profile=typeof member.displayname==='string'&&member.displayname!==item.author
        ?member.displayname.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim():'';
      // 与绑定账号长度上限一致；兼容现有跨端转发的整条文本长度校验。
      const name=[...profile].slice(0,100).join('')||item.author.slice(1,item.author.indexOf(':'));
      const label=name+' · 来自微信';
      const html=text=>text.replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
      const content={msgtype:'m.text',body:label+'\n'+item.body,format:'org.matrix.custom.html',
        formatted_body:'<strong>'+html(label)+'</strong><br>'+html(item.body).replace(/\r\n|[\r\n]/g,'<br>'),
        'space.pingxingxian.wechat':{author:item.author,body:item.body}};
      const payload=mode==='encrypted'?await crypto.encode(cfg,room,content):content;
      // 加密失败直接停止；不将明文发送到加密房间，也不让已关闭的房间继续发送。
      if(rooms.get(room)!==cfg)throw Error('ROOM_NOT_ALLOWED');
      const type=mode==='encrypted'?'m.room.encrypted':'m.room.message';
      const r=await request(cfg.token,'/rooms/'+enc(room)+'/send/'+type+'/'+enc(item.id),
        {method:'PUT',body:JSON.stringify(payload)});
      if(typeof r.event_id!=='string'||!r.event_id.startsWith('$'))throw Error('No Matrix event ID');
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
