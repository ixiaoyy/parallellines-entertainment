import { readFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { createRequire } from 'node:module';
import { makeBindings } from './bindings-v4.mjs';
import { makeWechatV4,makeMatrixV4 } from './adapters-v4.mjs';
import { bindingVault } from './vault-v4.mjs';
import { createBindingApi } from './api-v4.mjs';
import { startWorkers } from './workers-v4.mjs';

const path=process.env.PINGX_WECHAT_CONFIG;
if(!path)throw Error('Missing PINGX_WECHAT_CONFIG');
try{
  const {rooms:configured,keyFile,port=3086}=JSON.parse(readFileSync(path,'utf8'));
  if(!Array.isArray(configured)||!configured.length||typeof keyFile!=='string')throw Error('Bad config');
  const rooms=new Map();
  for(const {room,bot,token,enabled} of configured){
    if(typeof room!=='string'||!room.startsWith('!')||!/^@wechat-bridge-[a-f0-9]{8}:matrix\.pingxingxian\.space$/.test(bot)||
      typeof token!=='string'||!token||rooms.has(room)||enabled!==true)throw Error('Bad room config');
    rooms.set(room,{bot,token,enabled});
  }
  const key=readFileSync(keyFile);
  const matrix=makeMatrixV4(rooms),wechat=makeWechatV4();
  const hub=makeBindings({matrix,wechat,repository:bindingVault(join(dirname(path),'bindings.enc.json'),key)});
  const qrcode=createRequire(import.meta.url)('qrcode');
  const srv=createBindingApi(hub,{prefix:'/_pingx/wechat/v1',allowedOrigin:'https://tavern.pingxingxian.space',
    renderQR:text=>qrcode.toDataURL(text,{type:'image/png',width:288,margin:3})});
  const address=process.env.PINGX_WECHAT_CONTAINER_NETWORK==='1'?'0.0.0.0':'127.0.0.1';
  srv.listen(port,address,()=>console.log('WECHAT_BINDING_READY'));
  const stop=startWorkers(hub,matrix,wechat,rooms,{logger:marker=>console.warn(marker)});
  const shutdown=()=>{stop();srv.close();};
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
}catch{console.error('WECHAT_BINDING_START_FAILED');process.exitCode=1;}
