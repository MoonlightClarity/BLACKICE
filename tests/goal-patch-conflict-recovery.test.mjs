import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {FilePatchStore} from '../lib/file-patches.mjs';
import {createWorkspaceToolHandler} from '../lib/workspace-tools.mjs';
import {ConversationGoals} from '../lib/conversation-goals.mjs';
import {observeGoalToolOutcome,detectNoProgressDispatchLoop,inFlightEffectSignature} from '../lib/goal-recovery-policy.mjs';

const patch=(extra={})=>({name:'relay_workspace',arguments:{
  action:'patch',path:'example.txt',oldText:'obsolete',newText:'replacement',expectedHash:'a'.repeat(64),...extra
}});
const denied=(operation,code='PATCH_CONFLICT')=>({
  ...observeGoalToolOutcome(operation,{success:false,code,actionDispatched:false,
    contentItems:[{type:'inputText',text:JSON.stringify({code,actionDispatched:false,error:'Precondition was not met'})}]}),
  at:'2026-11-30T03:00:00.000Z'
});
const repeated=(operation,code)=>Array.from({length:3},()=>denied(operation,code));
const parse=result=>JSON.parse(result.contentItems[0].text);

test('corrected hash, preimage and replacement each reach the patch validator after three prior conflicts',()=>{
  const original=patch(),history=repeated(original);
  for(const changed of [
    patch({expectedHash:'b'.repeat(64)}),
    patch({oldText:'freshly observed source'}),
    patch({newText:'a different intended replacement'}),
  ]){
    assert.notEqual(inFlightEffectSignature(original),inFlightEffectSignature(changed));
    assert.equal(detectNoProgressDispatchLoop(history,changed),null,
      'A prior conflict is evidence about one patch candidate, not a permanent denial of its file.');
  }
});

test('request and task context changes cannot clear an identical patch refusal',()=>{
  const history=repeated(patch({requestId:'old-request',taskContext:'old-context'}));
  const current=patch({requestId:'new-request',taskContext:'new-context'});
  assert.equal(detectNoProgressDispatchLoop(history,current)?.code,'GOAL_REPLAN_REQUIRED');
  assert.equal(detectNoProgressDispatchLoop(history,{...current,arguments:JSON.stringify(current.arguments)})?.code,'GOAL_REPLAN_REQUIRED');
});

test('different failed patch candidates do not combine into three identical refusals',()=>{
  const original=patch(),changed=patch({expectedHash:'b'.repeat(64)});
  const history=[denied(original),denied(original),denied(changed)];
  assert.equal(detectNoProgressDispatchLoop(history,original),null);
  history.push(denied(original));
  assert.equal(detectNoProgressDispatchLoop(history,original)?.code,'GOAL_REPLAN_REQUIRED');
  assert.equal(detectNoProgressDispatchLoop(history,changed),null);
});

test('legacy patch refusals without an exact identity do not lock all edits to a file',()=>{
  const history=repeated(patch()).map(({signature,...row})=>row);
  assert.equal(detectNoProgressDispatchLoop(history,patch({expectedHash:'b'.repeat(64)})),null);
});

test('other failure codes, namespaced calls and browser guards keep their existing scope',()=>{
  assert.equal(detectNoProgressDispatchLoop(repeated(patch(),'AUTH_REQUIRED'),patch({newText:'changed'}))?.code,'GOAL_REPLAN_REQUIRED');
  const foreign={...patch(),namespace:'foreign'};
  assert.equal(detectNoProgressDispatchLoop(repeated(foreign),{...patch({expectedHash:'b'.repeat(64)}),namespace:'foreign'})?.code,'GOAL_REPLAN_REQUIRED');
  const browser=ref=>({name:'relay_browser',arguments:{action:'click',tabId:'same-page',ref}});
  assert.equal(detectNoProgressDispatchLoop(repeated(browser('old'),'BROWSER_REOBSERVE_REQUIRED'),browser('new'))?.code,'GOAL_REPLAN_REQUIRED');
  const write=text=>({name:'relay_workspace',arguments:{action:'write',path:'example.txt',text}});
  assert.equal(detectNoProgressDispatchLoop(repeated(write('old')),write('new'))?.code,'GOAL_REPLAN_REQUIRED');
});

async function fixture(t){
  const root=await mkdtemp(path.join(tmpdir(),'blackice-goal-patch-recovery-')),cwd=path.join(root,'project');
  await mkdir(cwd);
  const file=path.join(cwd,'example.txt'),initial='prefix current suffix\n';
  await writeFile(file,initial);
  const store=new FilePatchStore({dataDir:path.join(root,'data')});
  t.after(async()=>{await store.close();await rm(root,{recursive:true,force:true});});
  const conversations={states:{root:{}},async changeState(id,change){this.states[id]={...this.states[id],...change};}};
  const manager=new ConversationGoals({engine:{runs:new Map()},conversations,autoStart:false});
  const run={id:'turn',taskId:'root',goal:{id:'patch-recovery-goal'},goalEvidence:[],status:'running',settled:false};
  const handler=createWorkspaceToolHandler({cwd,patchStore:store,runId:run.id,nodeId:'agent'}),dispatched=[];
  const wrapped=manager.wrapTools(run,'agent',async(call,context)=>{dispatched.push(call);return handler(call,context);});
  return{file,initial,store,cwd,conversations,run,wrapped,dispatched};
}

test('Goal wrapper permits a fresh-hash correction while native hash and exact-text guards still prevent writes',async t=>{
  const f=await fixture(t),read={name:'relay_workspace',arguments:{action:'read',path:'example.txt'}};
  const originalHash=parse(await f.wrapped(read)).sha256;
  const stale=patch({oldText:'current',newText:'updated',expectedHash:'0'.repeat(64)});
  for(let i=0;i<3;i++){
    const failure=await f.wrapped(stale);
    assert.equal(parse(failure).code,'PATCH_CONFLICT');
    assert.equal(parse(failure).actionDispatched,false);
  }
  const beforeRepeat=f.dispatched.length;
  assert.equal((await f.wrapped({...stale,callId:'new-call-id'})).code,'GOAL_REPLAN_REQUIRED');
  assert.equal(f.dispatched.length,beforeRepeat,'An identical repeated failure never reaches the adapter.');
  assert.equal(await readFile(f.file,'utf8'),f.initial);
  assert.equal((await f.store.list({cwd:f.cwd})).total,0);
  const observed=parse(await f.wrapped(read));
  assert.equal(observed.sha256,originalHash);
  const corrected=await f.wrapped(patch({oldText:'current',newText:'updated',expectedHash:observed.sha256}));
  assert.equal(corrected.success,true,corrected.contentItems?.[0]?.text);
  assert.equal(await readFile(f.file,'utf8'),'prefix updated suffix\n');
  assert.equal((await f.store.list({cwd:f.cwd})).total,1);
  const current=parse(await f.wrapped(read));
  for(const invalid of [
    patch({oldText:'updated',newText:'final',expectedHash:'0'.repeat(64)}),
    patch({oldText:'not in the file',newText:'final',expectedHash:current.sha256}),
  ]){
    const count=f.dispatched.length,result=await f.wrapped(invalid);
    assert.equal(f.dispatched.length,count+1,'Changed candidates are checked by the native adapter.');
    assert.equal(parse(result).code,'PATCH_CONFLICT');
    assert.equal(parse(result).actionDispatched,false);
    assert.equal(await readFile(f.file,'utf8'),'prefix updated suffix\n');
  }
  assert.equal((await f.store.list({cwd:f.cwd})).total,1,'Rejected candidates create no patch receipt or file change.');
});

test('unknown and recorded-occurred patch effects still block corrected-candidate dispatch',async t=>{
  const f=await fixture(t);
  const corrected=patch({oldText:'current',newText:'updated',expectedHash:createHash('sha256').update(f.initial).digest('hex')});
  f.run.goalEvidence.push(...repeated(patch()));
  const unresolved={...observeGoalToolOutcome(corrected,{success:false,code:'TRANSPORT_LOST'}),
    id:'saved-patch-receipt',at:'2026-11-30T03:00:01.000Z'};
  f.conversations.states.root.goalUnresolvedEffects=[unresolved];
  assert.equal((await f.wrapped(corrected)).code,'GOAL_EFFECT_UNRESOLVED');
  unresolved.resolution={outcome:'occurred'};
  assert.equal((await f.wrapped(corrected)).code,'GOAL_EFFECT_RECORDED_OCCURRED');
  assert.equal(f.dispatched.length,0);
  assert.equal(await readFile(f.file,'utf8'),f.initial);
  assert.equal((await f.store.list({cwd:f.cwd})).total,0);
});
