import { readFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { createRequire } from 'node:module';
import { makeBindings } from './bindings-v4.mjs';
import { makeWechatV4,makeMatrixV4 } from './adapters-v4.mjs';
import { bindingVault } from './vault-v4.mjs';
import { createBindingApi } from './api-v4.mjs';
import { makeMatrixCrypto } from './matrix-crypto-v4.mjs';
import { startWorkers } from './workers-v4.mjs';

if(Number(process.versions.node.split('.')[0])<24)throw Error('WeChat bridge requires Node.js 24');
const path=process.env.PINGX_WECHAT_CONFIG;
if(!path)throw Error('Missing PINGX_WECHAT_CONFIG');
try{
  const {rooms:configured,keyFile,port=3086,selfService}=JSON.parse(readFileSync(path,'utf8'));
  if(!Array.isArray(configured)||(!configured.length&&!selfService)||typeof keyFile!=='string')throw Error('Bad config');
  const rooms=new Map();
  for(const {room,bot,token,enabled} of configured){
    if(typeof room!=='string'||!room.startsWith('!')||!/^@wechat-bridge-[a-f0-9]{8}:matrix\.pingxingxian\.space$/.test(bot)||
      typeof token!=='string'||!token||rooms.has(room)||enabled!==true)throw Error('Bad room config');
    rooms.set(room,{bot,token,enabled});
  }
  const key=readFileSync(keyFile);
  // 自助入口只复用一个单独配置的非管理员机器人；凭据不会写入房间登记。
  let setup;
  if(selfService!==undefined){
    const {bot,token,maxRooms=32}=selfService;
    if(!/^@wechat-bridge-[a-f0-9]{8}:matrix\.pingxingxian\.space$/.test(bot)||
      typeof token!=='string'||!token||[...rooms.values()].some(row=>row.bot===bot||row.token===token)||
      !Number.isInteger(maxRooms)||maxRooms<1||maxRooms>32)throw Error('Bad self-service config');
    const repository=bindingVault(join(dirname(path),'rooms.enc.json'),key,'pingx-wechat-rooms-v4');
    const registered=repository.load(), seen=new Set();
    let enabledRooms=0;
    // 兼容旧版仅存房间 ID 的开通记录；新版也可保存原静态房间的开关。
    for(const value of registered){
      const {room,enabled,since,wideSince}=typeof value==='string'?{room:value,enabled:true,since:0}:value??{};
      if(typeof room!=='string'||!/^![a-zA-Z0-9._~=-]+(?::(?:matrix\.)?pingxingxian\.space)?$/.test(room)||
        seen.has(room)||typeof enabled!=='boolean'||!Number.isSafeInteger(since)||since<0||(wideSince!==undefined&&(!enabled||!Number.isSafeInteger(wideSince)||wideSince<since)))throw Error('Bad registered room');
      seen.add(room);
      if(rooms.has(room))rooms.set(room,{...rooms.get(room),enabled,since,wideSince});
      else if(enabled){
        if(++enabledRooms>maxRooms)throw Error('Too many self-service rooms');
        rooms.set(room,{bot,token,enabled,selfManaged:true,since,wideSince});
      }
    }
    setup={bot,token,maxRooms,repository};
  }
  // 现有机器人令牌即设备身份；不新增房间级配置或复用角色机器人的密钥。
  const botTokens=new Map();
  for(const {bot,token} of rooms.values()){
    if(botTokens.has(bot)&&botTokens.get(bot)!==token)throw Error('Duplicate bot devices');
    botTokens.set(bot,token);
  }
  const sdk=createRequire(import.meta.url)('@vector-im/matrix-bot-sdk');
  const crypto=makeMatrixCrypto({stateDir:join(dirname(path),'matrix-crypto'),sdk});
  const logger=marker=>console.warn(marker);
  const matrix=makeMatrixV4(rooms,fetch,setup,crypto,logger),wechat=makeWechatV4();
  const hub=makeBindings({matrix,wechat,logger,repository:bindingVault(join(dirname(path),'bindings.enc.json'),key)});
  const qrcode=createRequire(import.meta.url)('qrcode');
  const srv=createBindingApi(hub,{prefix:'/_pingx/wechat/v1',allowedOrigin:'https://tavern.pingxingxian.space',
    renderQR:text=>qrcode.toDataURL(text,{type:'image/png',width:288,margin:3})});
  const address=process.env.PINGX_WECHAT_CONTAINER_NETWORK==='1'?'0.0.0.0':'127.0.0.1';
  srv.listen(port,address,()=>console.log('WECHAT_BINDING_READY'));
  const stop=startWorkers(hub,matrix,wechat,rooms,{logger});
  let stopping=false;
  const shutdown=()=>{
    if(stopping)return;
    stopping=true;
    stop();
    srv.close();
    void crypto.close().catch(()=>{console.error('WECHAT_CRYPTO_CLOSE_FAILED');process.exitCode=1;});
  };
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
}catch{console.error('WECHAT_BINDING_START_FAILED');process.exitCode=1;}
