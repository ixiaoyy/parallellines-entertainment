import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bindingVault } from './vault-v4.mjs';
import { makeMatrixV4 } from './adapters-v4.mjs';

test('候选只返回同房已绑定的人和登记的房内 AI；回复查验使用 Matrix 原始信封',async()=>{
  const suffix=':matrix.pingxingxian.space';
  const owner='@alice'+suffix,bot='@wechat-bridge-1234abcd'+suffix,ai='@bot_sakana'+suffix;
  const fake='@bot_lookalike'+suffix, departed='@left'+suffix, otherAI='@bot_flux-the-cat'+suffix;
  const room='!source', cfg={bot,token:'bridge-token',enabled:true};
  let calls=0;
  const adapter=makeMatrixV4(new Map([[room,cfg]]),async(url,opts)=>{
    const path=decodeURIComponent(new URL(url).pathname);
    const reply=(data,status=200)=>new Response(JSON.stringify(data),{status});
    if(path.endsWith('/tavern-flux/v1/roles')){
      calls++;
      assert.equal(opts.method,'POST');
      assert.equal(opts.headers.Origin,'https://tavern.pingxingxian.space');
      assert.equal(opts.headers.Authorization,'Bearer viewer-token');
      return reply({roles:[{mxid:ai,name:'Sakana'},{mxid:otherAI,name:'Flux'}]});
    }
    if(path.endsWith('/joined_members')){
      assert.equal(opts.headers.Authorization,'Bearer viewer-token');
      return reply({joined:{[owner]:{display_name:'Alice'},[fake]:{display_name:'Sakana'},[ai]:{display_name:'custom'}}});
    }
    if(path.endsWith('/event/$target'))return reply({type:'m.room.encrypted',room_id:room,event_id:'$target',sender:owner});
    if(path.endsWith('/event/$wrong'))return reply({room_id:'!wrongRoom',event_id:'$wrong',sender:owner});
    throw Error(path);
  });
  assert.deepEqual(await adapter.senderOptions(room,'viewer-token',[owner,departed]),[
    {id:owner,name:'Alice',ai:false},{id:ai,name:'Sakana',ai:true}
  ]);
  assert.equal(await adapter.isAISender(room,fake),false);
  assert.equal(await adapter.isAISender(room,ai),true);
  assert.equal(calls,1);
  assert.equal(await adapter.replySender(room,'$target'),owner);
  assert.equal(await adapter.replySender(room,'$wrong'),null);
});

test('未启用筛选时保持旧加密信封；启用后旧服务不得按全部转发',t=>{
  const dir=mkdtempSync(join(tmpdir(),'wechat-filters-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'bindings.enc.json');
  const key=Buffer.alloc(32,11);
  const before=[{user:'@alice:matrix.pingxingxian.space',receiveMode:'mentions'}];
  const after=[{...before[0],receiveMode:'selected',filters:{senderIds:[],skipOtherMentions:true}}];
  bindingVault(file,key).save(before);
  assert.equal(JSON.parse(readFileSync(file)).v,1);
  assert.deepEqual(bindingVault(file,key).load(),before);
  bindingVault(file,key).save(after);
  assert.equal(JSON.parse(readFileSync(file)).v,2);
  assert.deepEqual(bindingVault(file,key).load(),after);
  const shared=[{...after[0],room:'!one',wechat:{owner:'first',bot:'bot',token:'secret'}},
    {...after[0],room:'!two',wechatBot:'bot'}];
  bindingVault(file,key).save(shared);
  assert.equal(JSON.parse(readFileSync(file)).v,4);
  assert.deepEqual(bindingVault(file,key).load(),shared);
});
