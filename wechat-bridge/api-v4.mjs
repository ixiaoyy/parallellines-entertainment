import { createServer } from 'node:http';
import { BindingError } from './bindings-v4.mjs';

const labels={SIGN_IN:401,ROOM_NOT_ALLOWED:403,ALREADY_BOUND:409,WECHAT_BOT_REUSED:409,ROOM_REQUIRED:400,BAD_ALIAS:400,ALIAS_TAKEN:409,WECHAT_ALREADY_CONNECTED:409,WECHAT_CHOICE_REQUIRED:409,SCAN_IN_PROGRESS:409,SCAN_EXPIRED:410,CAPACITY:429,
  ROOM_ENCRYPTED:409,ROOM_SETUP_BUSY:409,ROOM_SETUP_FAILED:409,CONSENT_REQUIRED:400,BAD_CODE:400,SCAN_CANCELLED:409,BAD_AUTHORIZATION:502,BAD_QR:502,NOT_BOUND:404,BAD_PREFERENCE:400};
async function body(request) {
  if(request.headers['content-type']?.split(';')[0]!=='application/json')throw new BindingError('BAD_BODY');
  const chunks=[];let bytes=0;
  for await(const chunk of request){
    bytes+=chunk.length;
    if(bytes>4096)throw new BindingError('BAD_BODY');
    chunks.push(chunk);
  }
  try{const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!value||Array.isArray(value)||typeof value!=='object')throw Error();return value;}
  catch{throw new BindingError('BAD_BODY');}
}

export function createBindingApi(hub,{prefix='/api/wechat-binding',allowedOrigin,renderQR}={}){
  return createServer(async(req,res)=>{
    const send=(status,data)=>{
      res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});
      res.end(JSON.stringify(data));
    };
    const [path,rawQuery]=req.url?.split('?',2)??[];
    if(path!==prefix&&path!==prefix+'/scan'&&path!==prefix+'/confirm'&&path!==prefix+'/eligibility'&&path!==prefix+'/cancel'&&path!==prefix+'/preferences'&&path!==prefix+'/room-config'&&path!==prefix+'/sender-options'&&path!==prefix+'/attach'&&path!==prefix+'/unify'&&path!==prefix+'/alias'&&path!==prefix+'/room-forward')return send(404,{code:'NOT_FOUND'});
    if(req.headers.origin&&req.headers.origin!==allowedOrigin)return send(403,{code:'BAD_ORIGIN'});
    if(req.headers.origin===allowedOrigin&&allowedOrigin){
      res.setHeader('access-control-allow-origin',allowedOrigin);
      res.setHeader('vary','Origin');
    }
    if(req.method==='OPTIONS'){
      if(!req.headers.origin||req.headers.origin!==allowedOrigin)return send(403,{code:'BAD_ORIGIN'});
      res.writeHead(204,{'access-control-allow-methods':'GET, POST, DELETE, OPTIONS',
        'access-control-allow-headers':'Authorization, Content-Type','cache-control':'no-store'});
      return res.end();
    }
    const token=/^Bearer ([A-Za-z0-9._~-]{1,4096})$/.exec(req.headers.authorization??'')?.[1];
    if(!token)return send(401,{code:'SIGN_IN'});
    try {
      const query=new URLSearchParams(rawQuery);
      if(query.getAll('room').length>1)throw new BindingError('ROOM_REQUIRED');
      const room=query.get('room')??undefined;
      if(path===prefix+'/sender-options'&&req.method==='GET')return send(200,{senders:await hub.senderOptions(token,room)});
      if(path===prefix && req.method==='GET')return send(200,{binding:await hub.status(token,room)});
      if(path===prefix && req.method==='DELETE')return send(200,await hub.unlink(token,room));
      if(req.method==='POST' && path!==prefix){
        const data=await body(req);
        if(path===prefix+'/preferences')return send(200,await hub.preferences(token,data.receiveMode,data.syncOwn,data.filters,data.room));
        if(path===prefix+'/attach')return send(200,await hub.attach(token,data.room,data.consent));
        if(path===prefix+'/alias')return send(200,await hub.setAlias(token,data.room,data.alias));
        if(path===prefix+'/unify')return send(200,await hub.unify(token,data.room,data.consent));
        if(path===prefix+'/cancel'){await hub.cancel(token,data.id);return send(200,{status:'cancelled'});}
        if(path===prefix+'/eligibility')return send(200,await hub.eligibility(token,data.room));
        if(path===prefix+'/room-forward')return send(200,await hub.setWide(token,data.room,data.enabled));
        if(path===prefix+'/room-config'){
          // 旧前端的 consent:true 仍可开启；新版使用显式布尔开关。
          if(Object.keys(data).length!==2||!Object.hasOwn(data,'room'))throw new BindingError('BAD_BODY');
          if(Object.hasOwn(data,'consent')&&data.consent!==true)throw new BindingError('CONSENT_REQUIRED');
          const enabled=Object.hasOwn(data,'consent')?true:data.enabled;
          if(typeof enabled!=='boolean')throw new BindingError('BAD_BODY');
          return send(200,await hub.setRoom(token,data.room,enabled));
        }
        if(path===prefix+'/scan'){
          const {qrContent,...session}=await hub.begin(token,data.room,data.consent,data.receiveMode,data.syncOwn);
          if(!renderQR)throw Error('QR_UNAVAILABLE');
          return send(201,{...session,qr:await renderQR(qrContent)});
        }
        return send(200,await hub.confirm(token,data.id,data.code));
      }
      return send(405,{code:'METHOD_NOT_ALLOWED'});
    } catch(e) {
      if(e instanceof BindingError)return send(labels[e.code]??400,{code:e.code});
      return send(502,{code:'BRIDGE_UNAVAILABLE'});
    }
  });
}