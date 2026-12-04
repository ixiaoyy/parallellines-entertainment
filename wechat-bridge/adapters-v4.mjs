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

export function makeMatrixV4(rooms,http=fetch) {
  const api=matrixOrigin+'/_matrix/client/v3', enc=encodeURIComponent;
  const request=(token,path,options={},ms=8000)=>json(api+path,{...options,
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'}},ms,http);
  const state=(cfg,room,type,sk='')=>request(cfg.token,'/rooms/'+enc(room)+'/state/'+type+'/'+enc(sk));
  async function roomReady(room){
    const cfg=rooms.get(room);
    if(!cfg||cfg.enabled!==true)return false;
    try{
      const [who,join,vis,bridge]=await Promise.all([
        request(cfg.token,'/account/whoami'),state(cfg,room,'m.room.join_rules'),
        state(cfg,room,'m.room.history_visibility'),state(cfg,room,'m.room.member',cfg.bot)
      ]);
      if(who.user_id!==cfg.bot||bridge.membership!=='join'||join.join_rule!=='invite'||
        vis.history_visibility!=='joined')return false;
      try {await state(cfg,room,'m.room.encryption');return false;}
      catch(e){return e.status===404;}
    }catch(e){if([401,403,404].includes(e.status))return false;throw e;}
  }
  return {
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
      if(!cfg||cfg.enabled!==true)throw Error('ROOM_NOT_ALLOWED');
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