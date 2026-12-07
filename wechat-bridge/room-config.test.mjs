import test from 'node:test';
import assert from 'node:assert/strict';
import { makeMatrixV4 } from './adapters-v4.mjs';
import { makeBindings } from './bindings-v4.mjs';
import { createBindingApi } from './api-v4.mjs';

test('room owner opens an eligible room via HTTP; members then start independent scans',async t=>{
  const domain=':matrix.pingxingxian.space';
  const owner='@owner'+domain, member='@member'+domain, bot='@wechat-bridge-1234abcd'+domain;
  const room='!private', other='!other';
  const members=new Map([[owner,'join'],[member,'join']]);
  let joinRule='invite', history='joined', encrypted=false, inviteCount=0, joinCount=0, qrCount=0;
  const rooms=new Map(), saved=[];
  const reply=(value,status=200)=>new Response(JSON.stringify(value),{status});
  const http=async (url,opts)=>{
    const u=new URL(url), path=decodeURIComponent(u.pathname), who=opts.headers.Authorization.slice(7);
    assert.equal(u.origin,'https://matrix.pingxingxian.space');
    if(path.endsWith('/account/whoami'))return reply({user_id:{owner,member,bridge:bot}[who]});
    if(path.includes('/rooms/'+other+'/'))return reply({},403);
    if(path.endsWith('/state/m.room.create/')){
      assert.equal(u.searchParams.get('format'),'event');
      return reply({sender:owner,content:{room_version:'12'}});
    }
    if(path.endsWith('/state/m.room.join_rules/'))return reply({join_rule:joinRule});
    if(path.endsWith('/state/m.room.history_visibility/'))return reply({history_visibility:history});
    if(path.endsWith('/state/m.room.encryption/'))return encrypted?reply({algorithm:'test'}):reply({},404);
    if(path.includes('/state/m.room.member/')){
      const value=members.get(path.split('/').at(-1));
      return value?reply({membership:value}):reply({},404);
    }
    if(path.endsWith('/invite')){
      assert.equal(who,'owner');
      assert.deepEqual(JSON.parse(opts.body),{user_id:bot});
      inviteCount++; members.set(bot,'invite'); return reply({});
    }
    if(path.endsWith('/join/'+room)){
      assert.equal(who,'bridge');
      assert.equal(members.get(bot),'invite');
      joinCount++; members.set(bot,'join'); return reply({room_id:room});
    }
    throw Error(path);
  };
  const matrix=makeMatrixV4(rooms,http,{bot,token:'bridge',maxRooms:32,repository:{save:ids=>saved.push(ids)}});
  const hub=makeBindings({matrix,wechat:{start:async()=>({challenge:'challenge'+ ++qrCount,content:'qr'})}});
  const api=createBindingApi(hub,{renderQR:async()=> 'data:image/png;base64,AA=='});
  await new Promise(resolve=>api.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>api.close(resolve)));
  const post=async(path,body,actor='owner')=>{
    const response=await fetch('http://127.0.0.1:'+api.address().port+'/api/wechat-binding/'+path,{
      method:'POST',headers:{authorization:'Bearer '+actor,'content-type':'application/json'},body:JSON.stringify(body)});
    return [response.status,await response.json()];
  };
  assert.deepEqual(await post('eligibility',{room}),[200,{allowed:false,binding:null,canConfigure:true}]);
  assert.deepEqual(await post('eligibility',{room},'member'),[200,{allowed:false,binding:null,canConfigure:false}]);
  assert.equal((await post('room-config',{room,consent:true},'member'))[0],403);
  assert.equal((await post('room-config',{room,consent:false}))[0],400);
  assert.equal((await post('scan',{room,consent:true}))[0],403);
  encrypted=true;
  assert.equal((await post('room-config',{room,consent:true}))[0],403);
  encrypted=false; joinRule='public';
  assert.equal((await post('room-config',{room,consent:true}))[0],403);
  joinRule='invite'; history='shared';
  assert.equal((await post('room-config',{room,consent:true}))[0],403);
  history='joined'; members.set(owner,'leave');
  assert.equal((await post('room-config',{room,consent:true}))[0],403);
  members.set(owner,'join');
  assert.equal(inviteCount,0);
  assert.equal(qrCount,0);
  assert.deepEqual(await post('room-config',{room,consent:true}),[200,{allowed:true,binding:null,canConfigure:false}]);
  assert.equal((await post('room-config',{room,consent:true}))[0],200);
  assert.deepEqual(saved,[[room]]);
  assert.equal(inviteCount,1);
  assert.equal(joinCount,1);
  assert.deepEqual(await post('eligibility',{room},'member'),[200,{allowed:true,binding:null,canConfigure:false}]);
  assert.equal((await post('scan',{room:other,consent:true},'member'))[0],403);
  assert.equal((await post('scan',{room,consent:true},'owner'))[0],201);
  assert.equal((await post('scan',{room,consent:true},'member'))[0],201);
  assert.deepEqual(await post('eligibility',{room:other},'member'),[200,{allowed:false,binding:null,canConfigure:false}]);
  members.set(member,'leave');
  assert.equal(await matrix.permitted(room,member),false);
  members.set(bot,'leave');
  assert.equal(await matrix.permitted(room,owner),false);
});
