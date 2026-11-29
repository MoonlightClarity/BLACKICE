import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createChatOutcomeReviewer} from '../lib/chat-outcome-review.mjs';

const response=refs=>({decision:'respond',summary:'The admitted output is supported.',remaining:[],nextAction:'',evidenceRefs:refs,blockers:[],metadataOnlyRefs:[]});
const view=options=>JSON.parse(options.prompt.split('\nREVIEW DATA (JSON):\n').at(-1));
const model={id:'fixture',contextWindowTokens:258400,runtimeDefaultContextWindowTokens:272000,maxContextWindowTokens:872000,effectiveContextWindowPercent:95};

test('debug trace retains failed read, successful inspection credit, and original rejected assessment without changing repair policy',async t=>{
  const cwd=await mkdtemp(path.join(tmpdir(),'blackice-review-debug-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const trace=[],updates=[],prompts=[];let attempt=0,proofRef;
  const runtime={status:()=>({models:[model]}),async runAgent(options){
    prompts.push(options.prompt);attempt++;
    options.onEvent?.({type:'thread',threadId:'review-thread-'+attempt,turnId:'review-turn-'+attempt});
    const data=view(options);
    assert.equal(data.snapshot.savedReview.mode,'indexed-exact-sources');
    const proof=data.snapshot.evidence.records[1];
    assert.equal(proof.result,undefined,'the claimed large source must still require an actual archive read');
    proofRef??=proof.savedSource.ref;
    if(attempt===1){
      const failed=await options.onToolCall({name:'relay_directory_context',callId:'bad-read',arguments:{action:'read',ref:'saved-'+'0'.repeat(64)}});
      assert.equal(failed.success,false);
    }else{
      const actual=await options.onToolCall({name:'relay_directory_context',callId:'good-read',arguments:{action:'read',ref:proofRef}});
      assert.equal(actual.success,true);
    }
    return {output:JSON.stringify(response(['evidence-0002']))};
  }};
  const reviewer=createChatOutcomeReviewer({runtime,cwd,model:'fixture',authority:{developerInstructions:'Read-only assessment of admitted output.',sections:[]},
    auditRoot:path.join(cwd,'review'),onTrace:event=>{trace.push(structuredClone(event));if(event.receipt)event.receipt.success='observer-mutation';if(event.bindingCandidates?.[0])event.bindingCandidates[0].ids.push('observer-mutation');},onUpdate:event=>updates.push(event)});
  const records=[
    {id:'noise',source:'admitted-tool-delivery',tool:'relay_workspace',action:'read',success:true,result:{contentItems:[{type:'inputText',text:'Unrelated archived content. '.repeat(18000)}]}},
    {id:'proof',source:'admitted-tool-delivery',tool:'relay_workspace',action:'read',success:true,result:{contentItems:[{type:'inputText',text:'Exact synthetic output: 17 rows returned. '+('Archived output context. '.repeat(18000))}]}}
  ];
  const result=await reviewer.assess({input:'Report the admitted output.',candidate:{output:'The admitted output is supported.'},evidenceFingerprint:'evidence-revision-1',pendingEffects:[],
    evidence:{source:'current-admitted-tool-receipts',total:2,omitted:0,records}});
  assert.equal(result.decision,'respond');
  assert.equal(attempt,2);
  const rejected=trace.find(event=>event.phase==='assessment-record'&&event.record.status.startsWith('rejected'));
  assert.ok(rejected,'The rejected record is retained outside ordinary summary events.');
  assert.deepEqual(rejected.record.validation.uninspectedReferences,['evidence-0002']);
  assert.ok(rejected.record.evidenceInspection);
  assert.deepEqual(rejected.record.assessment.evidenceRefs,['evidence-0002']);
  const failed=trace.find(event=>event.phase==='read-result'&&event.callId==='bad-read');
  assert.equal(failed.creditReason,'failed-read');assert.deepEqual(failed.credited,[]);
  const good=trace.find(event=>event.phase==='read-result'&&event.callId==='good-read');
  assert.equal(good.receipt.success,true);assert.equal(good.creditReason,'credited');
  assert.ok(good.credited.some(row=>row.evidenceIds.includes('proof')));
  assert.ok(good.bindingCandidates.some(row=>row.ids.includes('proof')));
  assert.ok(Number.isSafeInteger(good.returned.offset)&&good.returned.end>good.returned.offset);
  assert.ok(trace.some(event=>event.phase==='provider-event'&&event.event.threadId==='review-thread-2'));
  assert.ok(updates.filter(e=>e.status==='repairing').every(e=>!Object.hasOwn(e,'evidenceInspection')&&!Object.hasOwn(e,'assessment')));
  assert.ok(prompts.every(prompt=>!prompt.includes('review.evidence.trace')));
});

test('debug trace callback failures cannot change an otherwise supported assessment',async t=>{
  const cwd=await mkdtemp(path.join(tmpdir(),'blackice-review-debug-failure-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const runtime={status:()=>({models:[model]}),runAgent:async()=>({output:JSON.stringify(response(['user-request']))})};
  for(const onTrace of [()=>{throw Error('trace unavailable');},()=>Promise.reject(Error('trace unavailable'))]){
    const reviewer=createChatOutcomeReviewer({runtime,cwd,model:'fixture',authority:{developerInstructions:'Read-only assessment.',sections:[]},onTrace});
    assert.equal((await reviewer.assess({input:'Summarize supplied text.',candidate:{output:'Summary.'},evidenceFingerprint:'zero',pendingEffects:[],evidence:{records:[],total:0,omitted:0}})).decision,'respond');
  }
});
