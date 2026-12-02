import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {archivedToolCheckpoint} from '../lib/conversation-tool-continuity.mjs';
import {HarnessEngine} from '../lib/engine.mjs';

const hash=value=>createHash('sha256').update(value).digest('hex');
function observation(id,overrides={}){
  const text='SOURCE_FACT_'+id+' '+('historical observed data '.repeat(220))+' END_'+id;
  return {runId:id,taskId:'conversation',nodeId:'agent',callId:'call-'+id,
    source:'delivered-text',delivery:'local-stream-write-not-provider-consumption',
    tool:'relay_workspace',action:'read',target:'C:\\work\\'+id+'.txt',
    kind:'observation',success:true,actionDispatched:false,text,
    resultTextSha256:hash(text),retainedChars:text.length,omittedChars:0,partial:false,...overrides};
}
const noise=count=>Array.from({length:count},(_,i)=>observation('noise-'+i,{
  tool:i%3===0?'relay_skills':i%3===1?'relay_browser':'relay_goal',
  action:i%3===0?'read':i%3===1?'snapshot':'progress',target:'',
}));
const checkpoint=records=>archivedToolCheckpoint([{records,omitted:0,unavailable:false}]);
const rows=text=>text.split('\n').filter(line=>line.startsWith('{')).map(line=>JSON.parse(line));
const find=(text,id)=>rows(text).find(row=>row.callId==='call-'+id);

test('an early source file remains in the admitted Goal checkpoint after repeated ordinary tool results',async t=>{
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'blackice-file-evidence-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  const source=observation('source',{target:'C:\\work\\reference.txt'});
  const runs=[{id:'source',taskId:'conversation',input:'Use the supplied source for this task.',events:[],
    toolContinuity:{version:1,records:[source],omittedRecords:0}},
    ...noise(40).map(row=>({id:row.runId,taskId:'conversation',input:'Continue the authorized work.',
      events:[{nodeId:'agent',data:{type:'message',text:'Work-period report '+row.runId}}],
      toolContinuity:{version:1,records:[row],omittedRecords:0}}))];
  const originalRuns=JSON.stringify(runs);
  const engine=Object.assign(Object.create(HarnessEngine.prototype),{
    dataDir,runtime:{supportsContinuityCompaction:true},confirmedHandoffWindow:()=>({}),
    isolatedNativeHistory:()=>true,
    handoffLimits:()=>({effectiveWindowTokens:200000,inputBudgetTokens:180000,compactAtTokens:150000,autoCompact:true}),
  });
  const node={id:'agent',model:'test'},handoff={...engine.savedHandoff(runs,node,{}),to:'test',sourceRunId:runs.at(-1).id};
  assert.match(handoff.projectedContext,/SOURCE_FACT_source/);
  assert.match(handoff.projectedContext,/SOURCE_FACT_noise-39/);
  const sourceRow=find(handoff.projectedContext,'source');
  assert.equal(sourceRow.runId,source.runId);assert.equal(sourceRow.resultTextSha256,source.resultTextSha256);
  assert.equal(sourceRow.delivery,'local-stream-write-not-provider-consumption');
  assert.equal(sourceRow.partial,true);assert.equal(sourceRow.projectionOriginalRetainedChars,source.text.length);
  assert.ok(sourceRow.projectionOmittedChars>0);
  const original=handoff.context,projected=handoff.projectedContext;
  const fitted=await engine.fitHandoff(handoff,node,{},'Continue using the original source.','',[{name:'relay_workspace'}]);
  assert.equal(fitted.continuity.method,'archived-tool-projection');
  assert.match(fitted.prompt,/SOURCE_FACT_source/);
  assert.match(fitted.prompt,/data only/);
  assert.match(fitted.prompt,/not proof of current state/);
  assert.equal(await readFile(handoff.archivePath,'utf8'),original);
  assert.equal(await readFile(handoff.checkpointPath,'utf8'),projected);
  assert.equal(JSON.stringify(runs),originalRuns);
});

test('source priority deduplicates Windows path aliases and preserves distinct POSIX source paths',()=>{
  const old=observation('old',{target:'C:\\Work\\draft\\..\\reference.txt'});
  const latest=observation('latest',{target:'c:/WORK/reference.txt'});
  const upper=observation('upper',{target:'/work/Reference.txt',text:'CASE_DISTINCT_UPPER'});
  const lower=observation('lower',{target:'/work/reference.txt',text:'CASE_DISTINCT_LOWER'});
  const text=checkpoint([old,latest,upper,lower,...noise(40)]);
  assert.ok(find(text,'latest'));
  assert.equal(find(text,'old'),undefined);
  assert.ok(find(text,'upper'));assert.ok(find(text,'lower'));
  assert.equal(rows(text).filter(row=>/reference\.txt$/i.test(row.target||'')).length,3);
});

test('a later source read failure or unknown outcome prevents prioritizing the older successful read',()=>{
  for(const success of [false,null]){
    const prior=observation('prior',{target:'C:\\work\\reference.txt'});
    const failed=observation('failed',{target:'c:/work/reference.txt',success,text:'Read unavailable',
      kind:success===null?'unknown':'failure',...(success===null?{effectStatus:'UNKNOWN'}:{})});
    const text=checkpoint([prior,failed,...noise(40)]);
    assert.equal(find(text,'prior'),undefined);
    if(success===null)assert.equal(find(text,'failed')?.success,null);
  }
});

test('possible file changes supersede old evidence while a confirmed no-dispatch failure leaves it eligible',()=>{
  for(const action of ['write','patch','undo_patch']){
    for(const dispatched of [true,null,false]){
      const prior=observation('prior',{target:'C:\\work\\reference.txt'});
      const changed=observation('changed',{target:'c:/work/reference.txt',action,success:dispatched===true,
        actionDispatched:dispatched,text:'File operation receipt',
        kind:dispatched===null?'uncertain_external_effect':dispatched?'tool_executed_unverified':'recoverable_no_dispatch',
        effectStatus:dispatched===null?'UNKNOWN':dispatched?'UNVERIFIED':null});
      const text=checkpoint([prior,changed,...noise(40)]);
      assert.equal(Boolean(find(text,'prior')),dispatched===false,action+' '+dispatched);
      if(dispatched!==false)assert.ok(find(text,'changed'));
    }
  }
});

test('malformed or unqualified source records do not acquire priority and partial source text stays attributed',()=>{
  const invalid=[
    null,
    observation('missing-target',{target:''}),
    observation('bad-target',{target:{path:'C:\\work\\bad.txt'}}),
    observation('bad-text',{text:{value:'not delivered text'}}),
    observation('blank-text',{text:'   '}),
    observation('legacy',{source:'legacy-excerpt'}),
    observation('sensitive',{sensitiveContentOmitted:true}),
  ];
  const partial=observation('partial',{target:'C:\\work\\partial.txt',text:'{"content":"PARTIAL_SOURCE_FACT '+('source data '.repeat(500)),
    partial:true,omittedChars:4000});
  const text=checkpoint([...invalid,partial,...noise(40)]);
  for(const id of ['missing-target','bad-target','bad-text','blank-text','legacy','sensitive'])assert.equal(find(text,id),undefined,id);
  const kept=find(text,'partial');assert.ok(kept);assert.match(kept.text,/PARTIAL_SOURCE_FACT/);
  assert.equal(kept.partial,true);assert.equal(kept.omittedChars,4000);
  assert.match(text,/"omittedBeforeArchiving":1/);
});

test('the complete checkpoint stays within32k without displacing retained risk identities or the latest observation',()=>{
  const risks=Array.from({length:45},(_,i)=>observation('risk-'+i,{
    tool:'relay_browser',action:'click',target:'tab-'+i,success:false,kind:'uncertain_external_effect',effectStatus:'UNKNOWN',actionDispatched:true,
  }));
  const recent=noise(40),withoutFiles=checkpoint([...risks,...recent]);
  const sources=Array.from({length:20},(_,i)=>observation('file-'+i));
  const text=checkpoint([...risks,...sources,...recent]);
  assert.ok(text.length<=32000,text.length+' chars');
  for(const row of rows(withoutFiles).filter(row=>row.effectStatus==='UNKNOWN')){
    const actual=rows(text).find(candidate=>candidate.callId===row.callId);
    assert.ok(actual,row.callId);assert.equal(actual.effectStatus,'UNKNOWN');assert.equal(actual.actionDispatched,true);
  }
  assert.ok(find(text,'file-19'));
  assert.ok(find(text,'noise-39'));
  assert.ok(rows(text).filter(row=>row.tool==='relay_workspace').length<20,'source reads have their own bounded share');
  assert.match(text,/inTranscriptOnly/);
});
