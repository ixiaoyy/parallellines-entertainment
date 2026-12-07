import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { matrixOrigin } from './bridge.mjs';

const MEGOLM='m.megolm.v1.aes-sha2';
// 上游将 SQLite 表示为内联常量（StoreType.Sqlite），没有运行时枚举导出。
const SQLITE=0;

/** 复用 Matrix SDK 管理设备密钥；不启用 SDK 自带轮询，避免同一设备重复消费密钥事件。 */
export function makeMatrixCrypto({stateDir, sdk}) {
  const {MatrixClient, MemoryStorageProvider, RustSdkCryptoStorageProvider, EncryptedRoomEvent, LogService}=sdk;
  // 上游诊断可能带事件内容或同步令牌，服务对外只记固定状态。
  const silent=()=>{};
  LogService.setLogger({info:silent,warn:silent,error:silent,debug:silent,trace:silent});
  class BoundedClient extends MatrixClient {
    doRequest(method,path,qs,body,timeout,...options){
      return super.doRequest(method,path,qs,body,Math.min(timeout??8000,8000),...options);
    }
  }
  const devices=new Map(), inFlight=new Set();
  let closing=false;
  // 0.12.0 没有公开销毁方法，显式释放底层 OlmMachine，避免 N-API 退出后析构。
  function release(crypto){
    const machine=crypto.engine?.machine;
    if(machine)machine.close();
  }
  function use(cfg,op){
    if(closing)return Promise.reject(Error('MATRIX_CRYPTO_STOPPED'));
    const result=Promise.resolve().then(()=>device(cfg)).then(op);
    inFlight.add(result);
    void result.then(()=>inFlight.delete(result),()=>inFlight.delete(result));
    return result;
  }
  function device(cfg){
    const cached=devices.get(cfg.bot);
    if(cached){
      if(cached.token!==cfg.token)throw Error('MATRIX_DEVICE_CHANGED');
      return cached.client;
    }
    const record={token:cfg.token,client:null};
    // 同一机器人每进程只初始化一次，防止房主连点或轮询同时打开密钥库。
    record.client=(async()=>{
      const path=join(stateDir,createHash('sha256').update(cfg.bot).digest('hex'));
      await mkdir(path,{mode:0o700,recursive:true});
      const store=new RustSdkCryptoStorageProvider(path,SQLITE);
      const client=new BoundedClient(matrixOrigin,cfg.token,new MemoryStorageProvider(),store);
      const identity=await client.getWhoAmI();
      const previous=await store.getDeviceId();
      if(identity.user_id!==cfg.bot||!identity.device_id||(previous&&previous!==identity.device_id)){
        throw Error('MATRIX_DEVICE_CHANGED');
      }
      try {
        await client.crypto.prepare();
        return client.crypto;
      } catch(error){release(client.crypto);throw error;}
    })().catch(error=>{
      if(devices.get(cfg.bot)===record)devices.delete(cfg.bot);
      throw error;
    });
    devices.set(cfg.bot,record);
    return record.client;
  }
  return {
    async ready(cfg){await use(cfg,()=>{});},
    async close(){
      closing=true;
      await Promise.allSettled(inFlight);
      const clients=await Promise.allSettled([...devices.values()].map(record=>record.client));
      for(const result of clients)if(result.status==='fulfilled')release(result.value);
      devices.clear();
    },
    async sync(cfg,response){
      await use(cfg,crypto=>crypto.updateSyncData(
        response.to_device?.events??[],response.device_one_time_keys_count??{},
        response.device_unused_fallback_key_types??response['org.matrix.msc2732.device_unused_fallback_key_types']??[],
        response.device_lists?.changed??[],response.device_lists?.left??[],
      ));
    },
    async decode(cfg,room,raw){
      if(raw?.type!=='m.room.encrypted'||raw.content?.algorithm!==MEGOLM)return null;
      const clear=await use(cfg,async crypto=>(await crypto.decryptRoomEvent(new EncryptedRoomEvent(raw),room)).raw);
      // 转发沿用 Matrix 信封上的房间、发送者和时间，不采用消息内容里自称的身份。
      if(clear?.type!=='m.room.message')return null;
      return {...raw,type:clear.type,content:clear.content};
    },
    async encode(cfg,room,content){
      const encrypted=await use(cfg,crypto=>crypto.encryptRoomEvent(room,'m.room.message',content));
      if(encrypted?.algorithm!==MEGOLM||typeof encrypted.ciphertext!=='string'||!encrypted.ciphertext){
        throw Error('MATRIX_ENCRYPTION_FAILED');
      }
      return encrypted;
    },
  };
}
