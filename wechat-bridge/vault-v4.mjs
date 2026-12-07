import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
export function bindingVault(file,key,scope='pingx-wechat-binding-v4') {
  const aad=Buffer.from(scope);
  const bindings=scope==='pingx-wechat-binding-v4';
  if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Invalid binding vault key');
  return {
    load(){
      let value;
      try{value=readFileSync(file,'utf8');}
      catch(e){if(e.code==='ENOENT')return [];throw e;}
      const packet=JSON.parse(value);
      if(packet.v!==1&&!(bindings&&[2,3,4].includes(packet.v)))throw Error('Unsupported binding vault');
      const d=createDecipheriv('aes-256-gcm',key,Buffer.from(packet.iv,'base64'));
      d.setAAD(aad); d.setAuthTag(Buffer.from(packet.tag,'base64'));
      const raw=Buffer.concat([d.update(Buffer.from(packet.data,'base64')),d.final()]);
      try{
        const rows=JSON.parse(raw.toString('utf8'));
        if(!Array.isArray(rows))throw Error('Invalid binding vault');
        return rows;
      } finally {raw.fill(0);}
    },
    save(rows){
      const iv=randomBytes(12), c=createCipheriv('aes-256-gcm',key,iv);
      c.setAAD(aad);
      const data=Buffer.concat([c.update(JSON.stringify(rows)),c.final()]);
      // 旧版不认识筛选偏好；让它拒绝启动，不把「选中发送者」降级成「全部」。
      // 同一账号的多房绑定需要逐房读取；旧进程不得把新数据当成单房处理。
      const multi=bindings&&new Set(rows.map(row=>row.user)).size!==rows.length;
      // 新版每个助手只保存一份授权，跨房订阅通过 wechatBot 引用它。
      const shared=bindings&&rows.some(row=>row.wechatBot!==undefined||row.relayFrom!==undefined||row.alias!==undefined);
      const v=shared?4:multi?3:bindings&&rows.some(row=>row.filters!==undefined)?2:1;
      const packet={v,iv:iv.toString('base64'),tag:c.getAuthTag().toString('base64'),data:data.toString('base64')};
      const tmp=file+'.'+randomUUID();
      writeFileSync(tmp,JSON.stringify(packet),{mode:0o600,flag:'wx',flush:true});
      try{renameSync(tmp,file);}catch(e){unlinkSync(tmp);throw e;}
    }
  };
}
