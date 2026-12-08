import test from 'node:test';
import assert from 'node:assert/strict';
import {makeBindings} from './bindings-v4.mjs';
const a='@alice:matrix.pingxingxian.space',b='@bob:matrix.pingxingxian.space',c='@carol:matrix.pingxingxian.space';
const d='@dave:matrix.pingxingxian.space',r='!room-one',s='!room-two', bot='@bridge:matrix.pingxingxian.space';
function setup(rows=[]){
  let now=1000000,id=0;
  const inbound=[],outbound=[],allowed=new Set([r+a,r+b,s+c,r+d]);
  const matrix={whoami:async x=>({a,b,c,d})[x],permitted:async(room,user)=>allowed.has(room+user),
    isRoomBot:(room,sender)=>sender===bot,send:async (room,item)=>inbound.push({room,...item}),
    roomRouteName:async room=>room===r?'小家子':'另一间房',
    messageNames:async(room,user)=>({roomName:room===r?'小家子':'其他房间',senderName:{[a]:'小脚丫',[b]:'小树',[c]:'小河'}[user]})};
  const wechat={start:async()=>{const challenge=String(++id);return {challenge,content:'qr-'+challenge};},
    status:async qr=>({status:'confirmed',credentials:{owner:'owner'+qr.challenge,bot:'bot'+qr.challenge,token:'secret'+qr.challenge}}),
    client:creds=>async (op,{msg})=>outbound.push({account:creds.owner,recipient:msg.to_user_id,context:msg.context_token,body:msg.item_list[0].text_item.text})};
  let stored=rows;
  const repository={load:()=>stored,save:value=>{stored=structuredClone(value);}};
  const reload=()=>makeBindings({matrix,wechat,now:()=>now,newId:()=>String(id),repository});
  const hub=reload();
  async function enroll(token,room){const scan=await hub.begin(token,room,true,'all',false,true);return hub.confirm(token,scan.id);}
  function wx(n,text,ts=now){return {from_user_id:'owner'+n,to_user_id:'bot'+n,message_type:1,message_id:n,
    context_token:'ctx'+n,create_time_ms:ts,item_list:[{type:1,text_item:{text}}]};}
  function mx(sender,extra={},time=now,room=r,id='$1'){return {type:'m.room.message',sender,room_id:room,origin_server_ts:time,
    event_id:id,content:{msgtype:'m.text',body:'from room',...extra}};}
  return {hub,matrix,wechat,inbound,outbound,allowed,enroll,wx,mx,reload,stored:()=>stored,advance:n=>now+=n};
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
test('微信首行标明房间名、简短房间号和发言人，正文与接收规则不变',async()=>{
  const x=setup();
  await x.enroll('a',r); await x.enroll('b',r); await x.enroll('d',r);
  await x.hub.fromWechat('bot2',x.wx(2,'Bob context'));
  await x.hub.fromWechat('bot3',x.wx(3,'Dave context'));
  let lookups=0;
  const lookup=x.matrix.messageNames;
  x.matrix.messageNames=(room,user)=>{lookups++;return lookup(room,user);};
  await x.hub.fromMatrix(r,x.mx(a,{body:'反向测试\n第二行'},undefined,r,'$label'));
  assert.equal(lookups,1);
  assert.equal(x.outbound.length,2);
  for(const {body} of x.outbound){
    assert.match(body,/^小家子（房间号 [0-9A-F]{6}）· 小脚丫\n反向测试\n第二行$/);
    assert.ok(!body.includes(a)&&!body.includes(r));
  }
});
test('个人选人和 AI 过滤：只收选中来源，识别他人回复及全体提及',async()=>{
  const x=setup();
  const ai='@bot_sakana:matrix.pingxingxian.space',unknown='@bot_other:matrix.pingxingxian.space';
  x.allowed.add(r+ai); x.allowed.add(r+unknown);
  // 测试候选目录仅包含本房实际已绑定成员和登记的 AI。
  x.matrix.senderOptions=async (room,_token,bound)=>{
    assert.equal(room,r);
    return [...bound.map(id=>({id,name:id,ai:false})),{id:ai,name:'Sakana',ai:true}];
  };
  x.matrix.isAISender=async(room,id)=>room===r&&id===ai;
  const references=[];
  x.matrix.replySender=async(room,id)=>{
    assert.equal(room,r); references.push(id);
    return {'$to_b':b,'$to_a':a}[id]??null;
  };
  x.matrix.messageNames=async(_room,id)=>({roomName:'小家子',senderName:id===ai?'Sakana':'小脚丫'});
  await x.enroll('a',r); await x.enroll('b',r); await x.enroll('c',s); await x.enroll('d',r);
  await x.hub.fromWechat('bot2',x.wx(2,'context'));
  await x.hub.preferences('a','all',false);
  await x.hub.fromWechat('bot1',x.wx(1,'context a'));
  x.outbound.length=0;
  assert.deepEqual((await x.hub.senderOptions('b')).map(x=>[x.id,x.ai]),[[a,false],[d,false],[ai,true]]);
  await assert.rejects(x.hub.preferences('b','selected',false,{senderIds:[c],skipOtherMentions:true}),{code:'BAD_PREFERENCE'});
  await assert.rejects(x.hub.preferences('b','selected',false,{senderIds:[unknown],skipOtherMentions:true}),{code:'BAD_PREFERENCE'});
  await x.hub.preferences('b','selected',false,{senderIds:[a,ai],skipOtherMentions:true});
  assert.ok(x.hub.matrixSenders(r).includes(ai));
  assert.ok(!x.hub.matrixSenders(r).includes(unknown));
  const n=(id,extra={},sender=ai)=>x.mx(sender,{msgtype:'m.notice',body:id,...extra},undefined,r,'$'+id);
  const reply=id=>({'m.relates_to':{'m.in_reply_to':{event_id:id}}});
  await x.hub.fromMatrix(r,x.mx(d,{'m.mentions':{user_ids:[b]}},undefined,r,'$unselected'));
  await x.hub.fromMatrix(r,x.mx(a,{'m.mentions':{user_ids:[b]}},undefined,r,'$selected'));
  await x.hub.fromMatrix(r,x.mx(a,{'m.mentions':{user_ids:[a,b]}},undefined,r,'$many'));
  await x.hub.fromMatrix(r,n('broadcast',{'m.mentions':{room:true}}));
  await x.hub.fromMatrix(r,n('another',reply('$to_a')));
  await x.hub.fromMatrix(r,n('missing',reply('$gone')));
  await x.hub.fromMatrix(r,n('plain'));
  await x.hub.fromMatrix(r,n('direct',{...reply('$to_b'),body:'> <@bob> 旧消息\n> 引用的第二行\n\n新回复'}));
  await x.hub.fromMatrix(r,n('unknown',{},unknown));
  await x.hub.fromMatrix(r,n('edit',{'m.relates_to':{rel_type:'m.replace','m.in_reply_to':{event_id:'$to_b'}}}));
  const received=x.outbound.filter(o=>o.recipient==='owner2').map(o=>o.body.split('\n').at(-1));
  assert.deepEqual(received,['from room','plain','新回复']);
  assert.deepEqual(references,['$to_a','$gone','$to_b']);
  assert.ok(x.outbound.every(o=>o.recipient!=='owner1'||!o.body.includes('Sakana')));
  await x.hub.preferences('b','all',false);
  assert.deepEqual((await x.hub.status('b')).filters,{senderIds:[a,ai],skipOtherMentions:true});
  await x.hub.fromMatrix(r,n('notSelectedMode'));
  assert.equal(x.outbound.filter(o=>o.recipient==='owner2').length,3);
});
test('扫码一次后逐房确认，同一个微信助手不猜目标房间',async()=>{
  const x=setup();
  x.allowed.add(s+a);
  await x.enroll('a',r);
  assert.equal((await x.hub.eligibility('a',s)).canReuseWechat,true);
  await assert.rejects(x.hub.begin('a',s,true),{code:'WECHAT_ALREADY_CONNECTED'});
  await assert.rejects(x.hub.attach('a',s,false),{code:'CONSENT_REQUIRED'});
  await assert.rejects(x.hub.attach('a','!notJoined',true),{code:'ROOM_NOT_ALLOWED'});
  x.wechat.start=async()=>{throw Error('no second scan');};
  const attached=await x.hub.attach('a',s,true);
  assert.equal(attached.binding.room,s);
  assert.equal(attached.binding.receiveMode,'mentions');
  assert.equal((await x.hub.status('a',r)).receiveMode,'all');
  assert.equal(x.hub.leases().length,1);
  assert.equal(x.stored().filter(row=>row.wechat).length,1);
  assert.equal(x.stored().find(row=>row.room===s).wechatBot,'bot1');
  const rCode=(await x.hub.eligibility('a',r)).roomCode, sCode=attached.roomCode;
  assert.match(rCode,/^[0-9A-F]{6}$/);
  assert.notEqual(rCode,sCode);
  const packet=(id,text)=>({...x.wx(1,text),message_id:id});
  assert.equal(await x.hub.fromWechat('bot1',packet(1,'没有房间号')),false);
  assert.equal(x.inbound.length,0);
  assert.match(x.outbound.at(-1).body,/这条没发出/);
  assert.equal(await x.hub.fromWechat('bot1',packet(2,`#${rCode} 第一间`)),true);
  assert.equal(await x.hub.fromWechat('bot1',packet(3,`#${sCode} 第二间`)),true);
  assert.deepEqual(x.inbound.map(i=>[i.room,i.body]),[[r,'第一间'],[s,'第二间']]);
  // 房间设置不能误操作到第一间，重启仍只能用同一份授权。
  const loaded=x.reload();
  assert.equal(loaded.leases().length,1);
  await assert.rejects(loaded.unlink('a'),{code:'ROOM_REQUIRED'});
  await loaded.unlink('a',s);
  assert.equal((await loaded.status('a',r)).room,r);
  assert.equal(await loaded.status('a',s),null);
  assert.equal(await loaded.fromWechat('bot1',packet(4,`#${sCode} 旧去向`)),false);
  assert.equal(await loaded.fromWechat('bot1',packet(5,'只剩第一间')),true);
  assert.deepEqual(x.inbound.at(-1),{room:r,author:a,id:x.inbound.at(-1).id,body:'只剩第一间'});
});

test('旧两条授权只在本人明确选择后合并，偏好保留且不补发旧房间消息',async()=>{
  const filters={senderIds:[b],skipOtherMentions:true};
  const x=setup([
    {user:a,room:r,since:999000,receiveMode:'selected',syncOwn:true,filters,wechat:{owner:'owner1',bot:'bot1',token:'secret1'}},
    {user:a,room:s,since:999001,receiveMode:'mentions',syncOwn:false,wechat:{owner:'owner2',bot:'bot2',token:'secret2'}},
  ]);
  x.allowed.add(s+a);
  assert.equal((await x.hub.eligibility('a',s)).needsUnification,true);
  assert.equal(x.hub.leases().length,2);
  await assert.rejects(x.hub.unify('a',s,false),{code:'CONSENT_REQUIRED'});
  await assert.rejects(x.hub.unify('b',r,true),{code:'NOT_BOUND'});
  const picked=await x.hub.unify('a',s,true);
  assert.equal(picked.needsUnification,undefined);
  assert.equal(x.hub.leases().length,1);
  const first=await x.hub.status('a',r);
  assert.equal(first.boundAt,999000);
  assert.equal(first.receiveMode,'selected');
  assert.equal(first.syncOwn,true);
  assert.deepEqual(first.filters,filters);
  const firstRoom=await x.hub.eligibility('a',r);
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,'旧助手')),false);
  assert.equal(await x.hub.fromWechat('bot2',x.wx(2,`#${firstRoom.roomCode} 旧消息`,999999)),false);
  assert.equal(await x.hub.fromWechat('bot2',x.wx(2,`#${firstRoom.roomCode} 新消息`)),true);
  assert.equal(x.inbound.at(-1).room,r);
});
test('房间发到微信时，共用助手的会话连接，但各自过滤、分别标明去向',async()=>{
  const old={owner:'owner1',bot:'bot1',token:'secret1'};
  const x=setup([
    {user:a,room:r,since:999000,receiveMode:'all',syncOwn:false,wechat:old},
    {user:a,room:s,since:999000,receiveMode:'mentions',syncOwn:false,wechatBot:old.bot},
    {user:b,room:r,since:999000,receiveMode:'mentions',syncOwn:false,wechat:{owner:'owner2',bot:'bot2',token:'secret2'}},
    {user:c,room:s,since:999000,receiveMode:'mentions',syncOwn:false,wechat:{owner:'owner3',bot:'bot3',token:'secret3'}},
  ]);
  x.allowed.add(s+a);
  const rCode=(await x.hub.eligibility('a',r)).roomCode;
  const sCode=(await x.hub.eligibility('a',s)).roomCode;
  assert.equal(await x.hub.fromWechat('bot1',x.wx(1,`#${rCode} 开始收发`)),true);
  await x.hub.fromMatrix(r,x.mx(b,{body:'第一间消息'},undefined,r,'$first'));
  await x.hub.fromMatrix(s,x.mx(c,{body:'没提及所以略过'},undefined,s,'$skip'));
  await x.hub.fromMatrix(s,x.mx(c,{body:'第二间消息','m.mentions':{user_ids:[a]}},undefined,s,'$second'));
  assert.deepEqual(x.outbound.map(item=>[item.recipient,item.context,item.body]),[
    ['owner1','ctx1',`小家子（房间号 ${rCode}）· 小树\n第一间消息`],
    ['owner1','ctx1',`其他房间（房间号 ${sCode}）· 小河\n第二间消息`],
  ]);
});
test('微信可以用带空格分隔的实际房间名、别名或房间号，重名不误发',async()=>{
  const x=setup();x.allowed.add(s+a);await x.enroll('a',r);await x.hub.attach('a',s,true);
  let n=0;
  const send=text=>x.hub.fromWechat('bot1',{...x.wx(1,text),message_id:++n});
  await assert.rejects(x.hub.setAlias('a',r,'两个 字'),{code:'BAD_ALIAS'});
  assert.equal((await x.hub.setAlias('a',r,'家')).binding.alias,'家');
  await assert.rejects(x.hub.setAlias('a',s,'家'),{code:'ALIAS_TAKEN'});
  assert.equal(await send('家   今晚见'),true);
  x.matrix.roomRouteName=async room=>room===r?'小家子':'学习 讨论';
  assert.equal(await send('学习 讨论   要看资料'),true);
  x.matrix.roomRouteName=async()=> '小家子';
  assert.equal(await send('小家子 吃饭了吗'),false);
  assert.equal(await send('#'+(await x.hub.eligibility('a',s)).roomCode+' 用房间号'),true);
  assert.deepEqual(x.inbound.map(({room,body})=>[room,body]),[[r,'今晚见'],[s,'要看资料'],[s,'用房间号']]);
  await x.hub.setAlias('a',r,'');
  assert.equal((await x.hub.status('a',r)).alias,undefined);
});
test('房主扩大房间转发后可收未绑定成员的新文字，自己的默认不回推',async()=>{
  const x=setup();
  let since;
  x.matrix.wideSince=()=>since;
  x.matrix.setWide=async(_token,_room,user,enabled)=>{
    if(user!==a)return 'ROOM_NOT_ALLOWED';
    since=enabled?1000010:undefined;
    return null;
  };
  x.matrix.messageNames=async()=>({roomName:'小家子',senderName:'发言人'});
  await x.enroll('a',r);
  await x.hub.fromWechat('bot1',x.wx(1,'激活'));
  await x.hub.fromMatrix(r,x.mx(d,{},undefined,r,'$before'));
  assert.deepEqual(x.outbound,[]);
  await assert.rejects(x.hub.setWide('d',r,true),{code:'ROOM_NOT_ALLOWED'});
  await x.hub.setWide('a',r,true);
  x.advance(20);
  await x.hub.fromMatrix(r,x.mx(d,{},1000009,r,'$history'));
  await x.hub.fromMatrix(r,x.mx(a,{},undefined,r,'$self'));
  await x.hub.fromMatrix(r,x.mx(d,{},undefined,r,'$live'));
  assert.equal(x.outbound.length,1);
  await x.hub.setWide('a',r,false);
  await x.hub.fromMatrix(r,x.mx(d,{},undefined,r,'$off'));
  assert.equal(x.outbound.length,1);
});
test('已获得的微信回发凭证重启后继续用，不用用户先发消息',async()=>{
  const x=setup();
  await x.enroll('a',r);
  await x.enroll('b',r);
  assert.equal(await x.hub.fromWechat('bot2',x.wx(2,'建立会话')),true);
  assert.equal(x.stored().find(row=>row.wechat.bot==='bot2').contextToken,'ctx2');
  assert.equal(x.stored().find(row=>row.wechat.bot==='bot1').contextToken,undefined);
  const restarted=x.reload();
  assert.equal((await restarted.eligibility('b',r)).needsWechatMessage,undefined);
  await restarted.fromMatrix(r,x.mx(a,{body:'重启后直接发'},undefined,r,'$after-restart'));
  assert.equal(x.outbound.length,1);
  assert.equal(x.outbound[0].recipient,'owner2');
  assert.equal(x.outbound[0].context,'ctx2');
});

test('微信明确拒绝旧凭证才清除；一般推送失败保留凭证和绑定',async()=>{
  const x=setup();
  await x.enroll('a',r);await x.enroll('b',r);
  await x.hub.fromWechat('bot2',x.wx(2,'建立会话'));
  const normalClient=x.wechat.client;
  x.wechat.client=()=>async()=>{throw Object.assign(Error('prepare failure'),{code:-2});};
  await x.hub.fromMatrix(r,x.mx(a,{},undefined,r,'$uncertain'));
  const refused=await x.hub.eligibility('b',r);
  assert.equal(refused.wechatDeliveryRejected,true);
  assert.equal(refused.needsWechatMessage,undefined);
  assert.equal(x.stored().find(row=>row.wechat.bot==='bot2').contextToken,'ctx2');
  x.wechat.client=()=>async()=>{throw Object.assign(Error('rejected'),{code:-2,contextRejected:true});};
  await x.hub.fromMatrix(r,x.mx(a,{},undefined,r,'$expired'));
  const expired=await x.hub.eligibility('b',r);
  assert.equal(expired.needsWechatMessage,true);
  assert.equal(expired.binding.room,r);
  assert.equal(x.stored().find(row=>row.wechat.bot==='bot2').contextToken,undefined);
  x.wechat.client=normalClient;
  await x.hub.fromWechat('bot2',{...x.wx(2,'新会话'),message_id:222,context_token:'fresh-context'});
  const recovered=x.reload();
  await recovered.fromMatrix(r,x.mx(a,{},undefined,r,'$recovered'));
  assert.equal(x.outbound.at(-1).context,'fresh-context');
});
