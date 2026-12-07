import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import renderer from 'qrcode';
import { createBindingApi } from './api-v4.mjs';
import { bindingVault } from './vault-v4.mjs';
import { makeBindings } from './bindings-v4.mjs';
import { makeWechatV4,makeMatrixV4 } from './adapters-v4.mjs';

const room='!configured', secondRoom='!configured-two', user='@one:matrix.pingxingxian.space', bot='@wechat-bridge-1234abcd:matrix.pingxingxian.space';
const reply=(obj,status=200)=>new Response(JSON.stringify(obj),{status});
test('actual HTTP API: trusted Matrix session, QR confidentiality, PIN, persisted restart and unlink',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'wechat-v4-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'test.enc'), vault=bindingVault(file,Buffer.alloc(32,6));
  const wechatHttp=async(url,opts)=>{
    const u=new URL(url); assert.equal(u.hostname,'ilinkai.weixin.qq.com');
    if(u.pathname.endsWith('/get_bot_qrcode')){
      assert.deepEqual(JSON.parse(opts.body),{local_token_list:[]});
      return reply({qrcode:'private-challenge',qrcode_img_content:'for-qr-image'});
    }
    assert.equal(u.searchParams.get('qrcode'),'private-challenge');
    if(!u.searchParams.get('verify_code'))return reply({status:'need_verifycode'});
    assert.equal(u.searchParams.get('verify_code'),'1234');
    return reply({status:'confirmed',bot_token:'sensitive-wechat-token',ilink_bot_id:'wxbid',ilink_user_id:'wxuid'});
  };
  let roomIsEncrypted=false;
  const matrixHttp=async(url,opts)=>{
    const u=new URL(url); assert.equal(u.hostname,'matrix.pingxingxian.space');
    const auth=opts.headers.Authorization;
    if(u.pathname.endsWith('/account/whoami')){
      if(auth==='Bearer alice')return reply({user_id:user});
      if(auth==='Bearer service-token')return reply({user_id:bot});
      return reply({},401);
    }
    assert.equal(auth,'Bearer service-token');
    if(u.pathname.includes('/m.room.member/'))return reply({membership:'join'});
    if(u.pathname.includes('/m.room.join_rules/'))return reply({join_rule:'invite'});
    if(u.pathname.includes('/m.room.history_visibility/'))return reply({history_visibility:'joined'});
    if(u.pathname.includes('/m.room.encryption/'))return roomIsEncrypted?reply({algorithm:'m.megolm.v1.aes-sha2'}):reply({},404);
    throw Error('Unexpected Matrix API: '+u.pathname);
  };
  const matrix=makeMatrixV4(new Map([room,secondRoom].map(id=>[id,{bot,token:'service-token',enabled:true}])),matrixHttp),wechat=makeWechatV4(wechatHttp);
  let hub=makeBindings({matrix,wechat,repository:vault});
  const server=createBindingApi(hub,{allowedOrigin:'https://tavern.pingxingxian.space',renderQR:async value=>{
    assert.equal(value,'for-qr-image');
    return renderer.toDataURL(value,{type:'image/png',width:288,margin:3});
  }});
  t.after(()=>new Promise(r=>server.close(r)));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const base='http://127.0.0.1:'+server.address().port+'/api/wechat-binding';
  const call=async(path='',{token='alice',origin='https://tavern.pingxingxian.space',...opts}={})=>{
    const r=await fetch(base+path,{...opts,headers:{authorization:'Bearer '+token,origin,'content-type':'application/json'}});
    assert.equal(r.headers.get('cache-control'),'no-store');
    return {status:r.status,data:await r.json()};
  };
  const post=(path,body,opts={})=>call(path,{method:'POST',body:JSON.stringify(body),...opts});
  const preflight=await fetch(base+'/scan',{method:'OPTIONS',headers:{origin:'https://tavern.pingxingxian.space','access-control-request-headers':'authorization,content-type','access-control-request-method':'POST'}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),'https://tavern.pingxingxian.space');
  assert.equal((await call('',{token:'forged'})).status,401);
  assert.equal((await call('',{origin:'https://different.example'})).status,403);
  assert.deepEqual((await post('/eligibility',{room:'!other'})).data,{allowed:false,binding:null});
  roomIsEncrypted=true;
  assert.equal((await post('/scan',{room,consent:true})).status,403);
  roomIsEncrypted=false;
  const qr=await post('/scan',{room,consent:true});
  assert.equal(qr.status,201);
  assert.match(qr.data.qr,/^data:image\/png;base64,iVBOR/);
  assert.ok(!JSON.stringify(qr.data).includes('private-challenge'));
  assert.deepEqual((await post('/confirm',{id:qr.data.id})).data,{status:'verify'});
  const complete=await post('/confirm',{id:qr.data.id,code:'1234'});
  assert.equal(complete.data.status,'confirmed');
  assert.equal(complete.data.binding.room,room);
  assert.ok(!JSON.stringify(complete.data).includes('sensitive-wechat-token'));
  assert.ok(!readFileSync(file,'utf8').includes('sensitive-wechat-token'));
  hub=makeBindings({matrix,wechat,repository:vault});
  assert.equal((await hub.status('alice')).room,room);
  assert.equal((await post('/scan',{room:secondRoom,consent:true})).data.code,'WECHAT_ALREADY_CONNECTED');
  assert.equal((await post('/attach',{room:secondRoom,consent:false})).status,400);
  const second=await post('/attach',{room:secondRoom,consent:true});
  assert.equal(second.status,200);
  assert.equal(second.data.binding.room,secondRoom);
  assert.match(second.data.roomCode,/^[0-9A-F]{6}$/);
  assert.equal(JSON.parse(readFileSync(file,'utf8')).v,4);
  assert.ok(!JSON.stringify(second.data).includes('sensitive-wechat-token'));
  assert.equal((await call('',{method:'DELETE'})).data.code,'ROOM_REQUIRED');
  assert.equal((await call('?room='+encodeURIComponent(secondRoom),{method:'DELETE'})).status,200);
  assert.equal((await hub.status('alice')).room,room);
  assert.equal((await call('',{method:'DELETE'})).status,200);
  assert.deepEqual(vault.load(),[]);
});