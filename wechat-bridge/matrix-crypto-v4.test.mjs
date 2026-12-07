import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMatrixV4 } from './adapters-v4.mjs';

test('加密房间可由房主开启；只收解密文本，回发失败时不降级成明文',async()=>{
  const room='!encrypted:matrix.pingxingxian.space';
  const owner='@owner:matrix.pingxingxian.space';
  const bot='@wechat-bridge-1234abcd:matrix.pingxingxian.space';
  const outsider='@outside:matrix.pingxingxian.space';
  const algorithm='m.megolm.v1.aes-sha2';
  const rooms=new Map(), calls=[], sent=[];
  let joined=false, canDecrypt=true, canEncrypt=true;
  const encrypted={type:'m.room.encrypted',sender:owner,event_id:'$test',
    origin_server_ts:Date.now(),room_id:room,content:{algorithm,ciphertext:'cipher'}};
  const http=async(url,opts)=>{
    const u=new URL(url),path=decodeURIComponent(u.pathname);
    const token=opts.headers.Authorization.slice(7);
    const reply=(data,status=200)=>new Response(JSON.stringify(data),{status});
    if(path.endsWith('/state/m.room.create/'))return reply({sender:owner,content:{room_version:'12'}});
    if(path.endsWith('/state/m.room.encryption/'))return reply({algorithm});
    if(path.endsWith('/account/whoami'))return reply({user_id:bot,device_id:'BRIDGE'});
    if(path.includes('/state/m.room.member/')){
      if(path.endsWith(bot))return joined?reply({membership:'join'}):reply({},404);
      return reply({membership:'join',displayname:'小脚丫'});
    }
    if(path.endsWith('/invite')){assert.equal(token,'owner');return reply({});}
    if(path.endsWith('/join/'+room)){joined=true;return reply({room_id:room});}
    if(path.endsWith('/sync')){
      assert.equal(u.searchParams.get('since'),'a');
      assert.deepEqual(JSON.parse(u.searchParams.get('filter')).room.rooms,[room]);
      return reply({next_batch:'b',to_device:{events:[{type:'m.room.encrypted',sender:owner}]}});
    }
    if(path.includes('/send/')){
      sent.push([path,JSON.parse(opts.body)]);
      return reply({event_id:'$sent'});
    }
    throw Error(path);
  };
  const sdk={
    async ready(){calls.push('ready');},
    async sync(_cfg,result){assert.equal(result.to_device.events.length,1);calls.push('keys');},
    async decode(_cfg,id,raw){
      assert.equal(id,room);
      assert.equal(raw,encrypted);
      if(!canDecrypt)throw Error('no key');
      assert.ok(calls.includes('keys'));
      return {...raw,type:'m.room.message',content:{msgtype:'m.text',body:'decrypted text'}};
    },
    async encode(_cfg,id,content){
      assert.equal(id,room);
      assert.equal(content.body,'小脚丫 · 来自微信\nfrom wechat');
      assert.equal(content.formatted_body,'<strong>小脚丫 · 来自微信</strong><br>from wechat');
      assert.deepEqual(content['space.pingxingxian.wechat'],{author:owner,body:'from wechat'});
      if(!canEncrypt)throw Error('key claim failed');
      return {algorithm,ciphertext:'encrypted-out'};
    }
  };
  const matrix=makeMatrixV4(rooms,http,{bot,token:'bot',maxRooms:32,repository:{save(){}}},sdk);
  assert.equal(await matrix.setRoom('member',room,outsider,true),'ROOM_NOT_ALLOWED');
  assert.equal(await matrix.setRoom('owner',room,owner,true),null);
  const cfg=rooms.get(room);
  assert.equal(await matrix.permitted(room,owner),true);
  await matrix.sync([[room,cfg]],'a');
  assert.equal(await matrix.decode(room,cfg,{...encrypted,type:'m.room.message'}),null);
  canDecrypt=false;
  assert.equal(await matrix.decode(room,cfg,encrypted),null);
  assert.equal((await matrix.roomSettings('owner',room,owner)).waitingForKeys,true);
  canDecrypt=true;
  const clear=await matrix.decode(room,cfg,encrypted);
  assert.equal(clear.content.body,'decrypted text');
  const item={author:owner,id:'1',body:'from wechat'};
  await matrix.send(room,item);
  assert.deepEqual(sent,[[ '/_matrix/client/v3/rooms/'+room+'/send/m.room.encrypted/1',{algorithm,ciphertext:'encrypted-out'}]]);
  canEncrypt=false;
  await assert.rejects(matrix.send(room,item),/key claim failed/);
  assert.equal(sent.length,1);
  await matrix.setRoom('owner',room,owner,false);
  assert.equal(await matrix.decode(room,cfg,encrypted),null);
  await assert.rejects(matrix.send(room,item),/ROOM_NOT_ALLOWED/);
  assert.equal(sent.length,1);
});
test('同一机器人只用一个同步游标，单房断层不影响另一房',async t=>{
  const {startWorkers}=await import('./workers-v4.mjs');
  const bot='@one-bot:matrix.pingxingxian.space', member='@member:matrix.pingxingxian.space';
  const first='!one',second='!two',cfg={bot,enabled:true,since:0};
  const rooms=new Map([[first,{...cfg}],[second,{...cfg}]]);
  const event={sender:member,origin_server_ts:10000,event_id:'$new'};
  const calls=[], warnings=[], delivered=[];
  let complete;
  const done=new Promise(resolve=>complete=resolve);
  const hub={leases:()=>[],matrixSenders:()=>[member],async fromMatrix(room,e){
    delivered.push([room,e]); complete();
  }};
  const matrix={async sync(group,cursor){
    calls.push([group.map(([id])=>id),cursor]);
    if(calls.length===1)return {next_batch:'base'};
    if(calls.length===2)return {next_batch:'next',keysSynced:true,rooms:{join:{
      [first]:{timeline:{limited:true,events:[event]}},[second]:{timeline:{events:[event]}}
    }}};
    return done.then(()=>({next_batch:'end'}));
  },async decode(_room,_cfg,e,keysSynced){assert.equal(keysSynced,true);return e;}};
  const stop=startWorkers(hub,matrix,{},rooms,{logger:msg=>warnings.push(msg),tickMs:100000});
  t.after(stop);
  const timeout=setTimeout(()=>complete(),1000);
  await done;
  clearTimeout(timeout);
  stop();
  assert.deepEqual(calls.slice(0,2),[[[first,second],undefined],[[first,second],'base']]);
  assert.deepEqual(delivered,[[second,event]]);
  assert.deepEqual(warnings,['MATRIX_TIMELINE_GAP']);
});
test('普通房间用成员昵称标明微信来源，兼容纯文本展示且不执行消息中的 HTML',async()=>{
  const room='!plain',bot='@wechat-bridge-1234abcd:matrix.pingxingxian.space';
  const author='@owner:matrix.pingxingxian.space';
  const cfg={bot,token:'bot-token',enabled:true};
  const sent=[];
  let displayname='小脚丫 <管理员> & 朋友';
  const matrix=makeMatrixV4(new Map([[room,cfg]]),async(url,opts)=>{
    const path=decodeURIComponent(new URL(url).pathname);
    const response=(data,status=200)=>new Response(JSON.stringify(data),{status});
    if(path.endsWith('/account/whoami'))return response({user_id:bot});
    if(path.endsWith('/state/m.room.encryption/'))return response({},404);
    if(path.endsWith('/m.room.member/'+bot))return response({membership:'join'});
    if(path.endsWith('/m.room.member/'+author))return response({membership:'join',displayname});
    if(path.endsWith('/send/m.room.message/one')){
      sent.push(JSON.parse(opts.body)); return response({event_id:'$wx'});
    }
    throw Error(path);
  });
  const item={id:'one',author,body:'测试 <img src=x>\n第二行'};
  await matrix.send(room,item);
  assert.deepEqual(sent[0],{
    msgtype:'m.text',body:'小脚丫 <管理员> & 朋友 · 来自微信\n测试 <img src=x>\n第二行',
    format:'org.matrix.custom.html',formatted_body:'<strong>小脚丫 &lt;管理员&gt; &amp; 朋友 · 来自微信</strong><br>测试 &lt;img src=x&gt;<br>第二行',
    'space.pingxingxian.wechat':{author,body:item.body},
  });
  displayname=author;
  await matrix.send(room,item);
  assert.match(sent[1].body,/^owner · 来自微信\n/);
  assert.ok(!sent[1].body.includes(author));
});
