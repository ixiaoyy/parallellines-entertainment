import { createHash, randomInt } from 'node:crypto';
export const wechatOrigin = 'https://ilinkai.weixin.qq.com';
export const matrixOrigin = 'https://matrix.pingxingxian.space';
const ver = '2.4.8';
const hash = value => createHash('sha256').update(value).digest('hex');
export function tencentOrigin(value) {
  const u = new URL(value ?? wechatOrigin);
  if (u.protocol !== 'https:' || !/^ilink[a-z0-9-]*\.weixin\.qq\.com$/.test(u.hostname) ||
      u.port || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw Error('不接受这个微信接口地址');
  return u.origin;
}
export function wxHeaders(token, post = true) {
  return { 'iLink-App-Id':'bot','iLink-App-ClientVersion': String((2 << 16) + (4 << 8) + 8),
    ...(post ? {'Content-Type':'application/json', AuthorizationType:'ilink_bot_token',
      'X-WECHAT-UIN':Buffer.from(String(randomInt(0x100000000))).toString('base64')} : {}),
    ...(token ? {Authorization:'Bearer '+token}: {}) };
}
export async function json(url, options = {}, ttl = 10000, http = fetch, maxBytes) {
  const r = await http(url, {...options, redirect:'error', signal:AbortSignal.timeout(ttl)});
  if (!r.ok) throw Object.assign(Error('HTTP '+r.status), {status:r.status});
  const parse=text=>JSON.parse(text, (key,value,ctx) => key === 'message_id' && typeof value === 'number' ? ctx.source : value);
  if(maxBytes===undefined)return parse(await r.text());
  // 房间成员目录可能很大；按实际响应字节限制读取，不只信任 Content-Length。
  const reader=r.body.getReader(), chunks=[];
  let size=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxBytes){await reader.cancel();throw Error('MATRIX_RESPONSE_TOO_LARGE');}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  return parse(Buffer.concat(chunks).toString('utf8'));
}
export function wxClient({origin,token}, http = fetch) {
  const base = tencentOrigin(origin);
  return async (path, payload, ttl) => {
    const result = await json(base+'/ilink/bot/'+path, {method:'POST', headers:wxHeaders(token),
      body:JSON.stringify({...payload, base_info:{channel_version:ver,bot_agent:'PingX-Pilot/0.1.0'}})}, ttl, http);
    for (const code of [result.ret,result.errcode]) if (code !== undefined && code !== 0) {
      // 只有明确点名会话凭证的拒绝才可以清除它，不记录微信返回的原文。
      const detail=typeof result.errmsg==='string'?result.errmsg:'';
      const contextRejected=path==='sendmessage'&&/context[ _-]*token|会话凭证/i.test(detail)&&/expired|invalid|过期|无效/i.test(detail);
      throw Object.assign(Error('微信接口错误 '+code),{code,...(contextRejected?{contextRejected:true}:{})});
    }
    return result;
  };
}
export function inboundText(message, binding, startedAt) {
  if (message?.from_user_id !== binding.owner || message.to_user_id !== binding.bot ||
      message.group_id || message.message_type !== 1 || message.delete_time_ms ||
      !Number.isSafeInteger(message.create_time_ms) || message.create_time_ms < startedAt ||
      !(typeof message.message_id === 'string' ? /^[1-9][0-9]{0,19}$/.test(message.message_id) : Number.isSafeInteger(message.message_id) && message.message_id > 0) ||
      !Array.isArray(message.item_list) || message.item_list.length !== 1 ||
      message.item_list[0]?.type !== 1 || message.item_list[0]?.ref_msg) return;
  const text = message.item_list[0].text_item?.text;
  if (typeof text !== 'string' || text.length>2000) return;
  return { text:text.trim(), id:hash(JSON.stringify([binding.bot,binding.owner,String(message.message_id)])),
    context:message.context_token };
}
export async function wxRespond(wx,binding,item,text,tag='pingx'){
  if(typeof item.context!=='string'||!item.context||item.context.length>=8192)return false;
  await wx('sendmessage',{msg:{from_user_id:'',to_user_id:binding.owner,
    client_id:tag+'-'+item.id.slice(0,32),message_type:2,message_state:2,context_token:item.context,
    item_list:[{type:1,text_item:{text}}]}},10000);
  return true;
}
