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

export function makeMatrixV4(rooms,http=fetch,selfService) {
  const api=matrixOrigin+'/_matrix/client/v3', enc=encodeURIComponent;
  const request=(token,path,options={},ms=8000)=>json(api+path,{...options,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},ms,http);
  const state=(cfg,room,type,sk='',query='')=>request(cfg.token,'/rooms/'+enc(room)+'/state/'+type+'/'+enc(sk)+query);
  // 房主身份取建房事件的发送者；已退房的创建者也不能开通。
  async function canConfigure(token,room,user){
    if(!selfService||user===selfService.bot)return false;
    const cfg={token};
    try {
      const [create,member,join,vis]=await Promise.all([
        state(cfg,room,'m.room.create','','?format=event'),state(cfg,room,'m.room.member',user),
        state(cfg,room,'m.room.join_rules'),state(cfg,room,'m.room.history_visibility')
      ]);
      if(create.sender!==user||member.membership!=='join'||join.join_rule!=='invite'||vis.history_visibility!=='joined')return false;
      return await unencrypted(cfg,room);
    } catch(e){if([401,403,404].includes(e.status))return false;throw e;}
  }
  async function unencrypted(cfg,room){
    try {await state(cfg,room,'m.room.encryption');return false;}
    catch(e){if(e.status===404)return true;throw e;}
  }
  async function roomReady(room,cfg=rooms.get(room)){
    if(!cfg||cfg.enabled!==true)return false;
    try{
      const [who,join,vis,bridge]=await Promise.all([
        request(cfg.token,'/account/whoami'),state(cfg,room,'m.room.join_rules'),
        state(cfg,room,'m.room.history_visibility'),state(cfg,room,'m.room.member',cfg.bot)
      ]);
      if(who.user_id!==cfg.bot||bridge.membership!=='join'||join.join_rule!=='invite'||
        vis.history_visibility!=='joined')return false;
      return await unencrypted(cfg,room);
    }catch(e){if([401,403,404].includes(e.status))return false;throw e;}
  }
  let opening=false;
  return {
    ...(selfService?{
      canConfigure:(token,room,user)=>!rooms.has(room)||rooms.get(room).selfManaged
        ?canConfigure(token,room,user):false,
      async openRoom(token,room,user){
        // 串行限制建桥副作用；已有静态开通不换机器人，自助房间只保存 ID。
        if(opening)return 'ROOM_SETUP_BUSY';
        opening=true;
        try {
          const existing=rooms.get(room);
          if(existing&&!existing.selfManaged)return 'ROOM_NOT_ALLOWED';
          if(!await canConfigure(token,room,user))return 'ROOM_NOT_ALLOWED';
          const configured=[...rooms].filter(([,cfg])=>cfg.selfManaged).map(([id])=>id);
          if(!existing&&configured.length>=selfService.maxRooms)return 'CAPACITY';
          const cfg={bot:selfService.bot,token:selfService.token,enabled:true,selfManaged:true};
          if(!await roomReady(room,cfg)){
            const who=await request(cfg.token,'/account/whoami');
            if(who.user_id!==cfg.bot)return 'ROOM_SETUP_FAILED';
            const member=await state({token},room,'m.room.member',cfg.bot)
              .catch(e=>{if(e.status===404)return null;throw e;});
            if(member?.membership!=='join'){
              if(member?.membership!=='invite')await request(token,'/rooms/'+enc(room)+'/invite',
                {method:'POST',body:JSON.stringify({user_id:cfg.bot})});
              await request(cfg.token,'/join/'+enc(room),{method:'POST',body:'{}'});
            }
          }
          if(!await roomReady(room,cfg)||!await canConfigure(token,room,user))return 'ROOM_NOT_ALLOWED';
          if(!existing){
            selfService.repository.save([...configured,room]);
            rooms.set(room,cfg);
          }
          return null;
        } catch(e){
          if([400,401,403,404].includes(e.status))return 'ROOM_SETUP_FAILED';
          throw e;
        } finally {opening=false;}
      }
    }:{}),
    async whoami(token){
      try{return (await request(token,'/account/whoami')).user_id;}
      catch(e){if([401,403].includes(e.status))return null;throw e;}
    },
    isRoomBot:(room,sender)=>rooms.get(room)?.bot===sender && rooms.has(room),
    async permitted(room,user){
      const cfg=rooms.get(room);
      if(!cfg||user===cfg.bot||!await roomReady(room))return false;
      try{return (await state(cfg,room,'m.room.member',user)).membership==='join';}
      catch(e){if([401,403,404].includes(e.status))return false;throw e;}
    },
    async send(room,item){
      const cfg=rooms.get(room);
      // 出站前再确认房间仍符合自助桥接条件，房主移除机器人后停止转发。
      if(!cfg||cfg.enabled!==true||(cfg.selfManaged&&!await roomReady(room)))throw Error('ROOM_NOT_ALLOWED');
      const r=await request(cfg.token,'/rooms/'+enc(room)+'/send/m.room.message/'+enc(item.id),
        {method:'PUT',body:JSON.stringify({msgtype:'m.text',body:'[微信 '+item.author+'] '+item.body,
          'space.pingxingxian.wechat':{author:item.author,body:item.body}})});
      if(typeof r.event_id!=='string'||!r.event_id.startsWith('$'))throw Error('No Matrix event ID');
    },
    async event(room,id){
      const cfg=rooms.get(room);
      if(!cfg||cfg.enabled!==true)return null;
      return request(cfg.token,'/rooms/'+enc(room)+'/event/'+enc(id));
    },
    async sync(room,cursor,senders){
      const cfg=rooms.get(room);
      if(!cfg||!await roomReady(room))return null;
      const q=new URLSearchParams({timeout:cursor?'20000':'0',filter:JSON.stringify({presence:{types:[]},
        account_data:{types:[]},room:{rooms:[room],include_leave:false,ephemeral:{types:[]},
        timeline:{types:['m.room.message'],senders:[cfg.bot,...senders],limit:100},state:{types:[]},account_data:{types:[]}}})});
      if(cursor)q.set('since',cursor);
      return request(cfg.token,'/sync?'+q,{},30000);
    }
  };
}