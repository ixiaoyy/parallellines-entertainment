import test from 'node:test';
import assert from 'node:assert/strict';
import {makeBindings} from './bindings-v4.mjs';
const a='@alice:matrix.pingxingxian.space',b='@bob:matrix.pingxingxian.space',c='@carol:matrix.pingxingxian.space';
const d='@dave:matrix.pingxingxian.space',r='!room-one',s='!room-two', bot='@bridge:matrix.pingxingxian.space';
function setup(){
  let now=1000000,id=0;
  const inbound=[],outbound=[],allowed=new Set([r+a,r+b,s+c,r+d]);
  const matrix={whoami:async x=>({a,b,c,d})[x],permitted:async(room,user)=>allowed.has(room+user),
    isRoomBot:(room,sender)=>sender===bot,send:async (room,item)=>inbound.push({room,...item})};
  const wechat={start:async()=>{const challenge=String(++id);return {challenge,content:'qr-'+challenge};},
    status:async qr=>({status:'confirmed',credentials:{owner:'owner'+qr.challenge,bot:'bot'+qr.challenge,token:'secret'+qr.challenge}}),
    client:creds=>async (op,{msg})=>outbound.push({account:creds.owner,recipient:msg.to_user_id,context:msg.context_token,body:msg.item_list[0].text_item.text})};
  const hub=makeBindings({matrix,wechat,now:()=>now,newId:()=>String(id)});
  async function enroll(token,room){const scan=await hub.begin(token,room,true,'all');return hub.confirm(token,scan.id);}
  function wx(n,text,ts=now){return {from_user_id:'owner'+n,to_user_id:'bot'+n,message_type:1,message_id:n,
    context_token:'ctx'+n,create_time_ms:ts,item_list:[{type:1,text_item:{text}}]};}
  function mx(sender,extra={},time=now,room=r,id='$1'){return {type:'m.room.message',sender,room_id:room,origin_server_ts:time,
    event_id:id,content:{msgtype:'m.text',body:'from room',...extra}};}
  return {hub,matrix,wechat,inbound,outbound,allowed,enroll,wx,mx,advance:n=>now+=n};
}
test('同房两人独立绑定、隔房不泄露、不回显，机器人消息只跨桥一次',async()=>{
  const x=setup();
  for(const [who,room] of [['a',r],['b',r],['c',s]])await x.enroll(who,room);
  for(const [n,word] of [[1,'alice'],[2,'bob'],[3,'carol']])assert.equal(await x.hub.fromWechat('bot'+n,x.wx(n,word)),true);
  assert.deepEqual(x.inbound.map(i=>[i.room,i.author]),[[r,a],[r,b],[s,c]]);
  await x.hub.fromMatrix(r,x.mx(a));
  assert.deepEqual(x.outbound.map(o=>[o.account,o.recipient,o.context]),[['owner2','owner2','ctx2']]);
  await x.hub.fromMatrix(r,x.mx(bot,{'space.pingxingxian.wechat':{author:b}},undefined,r,'$2'));
  await x.hub.fromMatrix(r,x.mx(bot,{'space.pingxingxian.wechat':{author:b}},undefined,r,'$2'));
  assert.deepEqual(x.outbound.map(o=>o.account),['owner2','owner1']);
});
test('无同意、无权限、冒用他人扫码、重复绑定均拒绝，响应不返回凭据',async()=>{
  const x=setup();
  await assert.rejects(x.hub.begin('a',r,false),{code:'CONSENT_REQUIRED'});
  await assert.rejects(x.hub.begin('a',s,true),{code:'ROOM_NOT_ALLOWED'});
  await assert.rejects(x.hub.begin('bad',r,true),{code:'SIGN_IN'});
  const q=await x.hub.begin('a',r,true);
  await assert.rejects(x.hub.confirm('b',q.id),{code:'SCAN_EXPIRED'});
  assert.deepEqual(await x.hub.confirm('a',q.id),{status:'confirmed',binding:{room:r,boundAt:1000000,receiveMode:'mentions',syncOwn:false}});
  await assert.rejects(x.hub.begin('a',r,true),{code:'ALREADY_BOUND'});
  x.wechat.status=async()=>({status:'confirmed',credentials:{bot:'anotherBot',owner:'owner1',token:'other'}});
  await assert.rejects(x.enroll('b',r),{code:'ALREADY_BOUND'});
});
test('退房、解绑、历史消息、冒名和非绑定成员均不会转发',async()=>{
  const x=setup();
  await x.enroll('a',r);await x.enroll('b',r);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(2,'wrong')),false);
  await x.hub.fromWechat('bot2',x.wx(2,'context'));
  for(const e of [x.mx(a,{},999999),x.mx(d,{'space.pingxingxian.wechat':{author:a}}),x.mx(bot,{}),x.mx(a,{},undefined,s),x.mx(a,{'m.relates_to':{}})])await x.hub.fromMatrix(r,e);
  x.allowed.delete(r+b);
  await x.hub.fromMatrix(r,x.mx(a));
  await x.hub.unlink('a');assert.equal(await x.hub.status('a'),null);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,'stale')),false);
  assert.deepEqual(x.outbound,[]);
});
test('扫码确认和解绑竞争时，不会让解绑账号重新激活',async()=>{
  const x=setup();
  const q=await x.hub.begin('a',r,true);
  let resolve,signal;
  const started=new Promise(r=>signal=r);
  x.wechat.status=async()=>{signal();return new Promise(r=>resolve=r);};
  const confirm=x.hub.confirm('a',q.id);
  await started;
  await x.hub.unlink('a');
  resolve({status:'confirmed',credentials:{bot:'bot1',owner:'owner1',token:'secret'}});
  await assert.rejects(confirm,{code:'SCAN_EXPIRED'});
  assert.equal(await x.hub.status('a'),null);
});
test('房间先发时只排队消息 ID，微信会话恢复后补发一次',async()=>{
  const x=setup();
  await x.enroll('a',r);await x.enroll('b',r);await x.enroll('c',s);
  const event=x.mx(a,{},undefined,r,'$queue');
  x.matrix.event=async (room,id)=>{assert.equal(room,r);assert.equal(id,event.event_id);return event;};
  await x.hub.fromMatrix(r,event);
  assert.deepEqual(x.outbound,[]);
  await x.hub.fromWechat('bot2',x.wx(2,'now active'));
  assert.deepEqual(x.outbound.map(x=>[x.recipient,x.context]),[['owner2','ctx2']]);
  await x.hub.fromWechat('bot2',x.wx(2,'now active'));
  assert.equal(x.outbound.length,1);
});
test('仅识别 Matrix 原生 @ 我，可独立同步房间自发消息，微信自发不回环',async()=>{
  const x=setup();
  await x.enroll('a',r);await x.enroll('b',r);
  await x.hub.preferences('a','all',true);
  await x.hub.preferences('b','mentions',false);
  await x.hub.fromWechat('bot1',x.wx(1,'context one'));
  await x.hub.fromWechat('bot2',x.wx(2,'context two'));
  await x.hub.fromMatrix(r,x.mx(a,{body:'plain @bob'},undefined,r,'$fake'));
  assert.deepEqual(x.outbound.map(o=>o.account),['owner1']);
  await x.hub.fromMatrix(r,x.mx(a,{'m.mentions':{user_ids:[b]}},undefined,r,'$true'));
  assert.deepEqual(x.outbound.map(o=>o.account).sort(),['owner1','owner1','owner2']);
  x.outbound.length=0;
  await x.hub.fromMatrix(r,x.mx(bot,{'space.pingxingxian.wechat':{author:a,body:'no loop'}},undefined,r,'$orig'));
  assert.deepEqual(x.outbound,[]);
  await x.hub.preferences('b','all',false);
  await x.hub.fromMatrix(r,x.mx(a,{},undefined,r,'$all'));
  assert.deepEqual(x.outbound.map(o=>o.account).sort(),['owner1','owner2']);
});test('关闭保留绑定，重新开启不补发两个方向的旧消息',async()=>{
  const x=setup();
  let opened=0;
  x.matrix.roomSince=()=>opened;
  x.matrix.setRoom=async (_token,_room,_user,enabled)=>{opened=enabled?1000200:null; return null;};
  await x.enroll('a',r); await x.enroll('b',r);
  await x.hub.fromWechat('bot2',x.wx(2,'context'));
  const older=x.mx(a,{},1000050,r,'$old');
  await x.hub.setRoom('a',r,false);
  x.advance(100);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,'closed')),false);
  assert.deepEqual(await x.hub.fromMatrix(r,x.mx(a)),[]);
  assert.equal((await x.hub.status('a')).room,r);
  await x.hub.setRoom('a',r,true);
  x.advance(100);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,'closed',1000100)),false);
  assert.deepEqual(await x.hub.fromMatrix(r,older),[]);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,'fresh')),true);
  await x.hub.fromMatrix(r,x.mx(a,{},undefined,r,'$new'));
  assert.equal(x.inbound.length,2);
  assert.deepEqual(x.outbound.map(o=>o.recipient),['owner2']);
});
