import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {applicationQueueHistory,confirmedApplicationItems,observedApplicationPosting,noteApplicationPosting,retainsApplicationTarget} from '../lib/goal-application-selection.mjs';
import {updateGoalWorkItems,goalWorkSelection,nextWorkAssignment} from '../lib/goal-work-items.mjs';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';

const id='11111111-2222-4333-8444-555555555555',other='aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ats='https://jobs.ashbyhq.com/example/'+id;
const address='https://careers.example.test/jobs/'+id;
const board='https://job-boards.greenhouse.io/another/jobs/545454';
const binding={goalId:'goal',nodeId:'agent',scope:'scope',generation:2,objective:'apply to jobs',runId:'run',at:'2026-01-01T00:00:00Z'};
const taskId='task';
const active=(key,targetUrl,operation)=>({key,targetUrl,status:'active',...(operation?{operation}:{})});
const rows=(...items)=>updateGoalWorkItems([],items,binding);
const hash=t=>createHash('sha256').update(t).digest('hex');
function observed(revision=1) {
  const url=address+'?ashby_jid='+id;
  return {browser:'relay',tabId:'tab',documentId:'tab:'+revision,observationReceipt:'obs-'+randomUUID(),url,
    frames:[{frame:'1-2',url,elements:[]},{frame:'3-4',url:ats+'/application',embeddingVisibility:{state:'visible'},
      elements:[{tag:'button',type:'submit',name:'Submit application',ref:'1-2_1-3-4:form:2',disabled:true}]}]};
}
const native=page=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]});
async function fixture(t) {
  const d=await mkdtemp(path.join(tmpdir(),'goal-queue-history-'));t.after(()=>rm(d,{recursive:true,force:true}));
  const file=path.join(d,'master.json');await writeFile(file,JSON.stringify({entries:[{url:ats,state:'confirmed'},{url:board,state:'confirmed'}]}));
  const store=new TaskExternalContextStore({dataDir:d,taskId});
  async function archived(page,rid='run'){
    const raw=JSON.stringify(page),meta=await store.save(raw,'relay_browser');
    const delivered=JSON.stringify({browser:page.browser,tabId:page.tabId,url:page.url,documentId:page.documentId,
      observationReceipt:page.observationReceipt,externalContext:true,reference:meta.reference,tool:'relay_browser',contentIndex:0});
    return {id:rid,taskId,settled:true,goal:{id:binding.goalId,generation:1},toolContinuity:{records:[{
      runId:rid,nodeId:binding.nodeId,taskId,tool:'relay_browser',target:page.tabId,action:'click',success:true,
      source:'delivered-text',delivery:'local-stream-write-not-provider-consumption',text:delivered,resultTextSha256:hash(delivered),
      sourceChars:delivered.length,omittedChars:0,retainedChars:delivered.length
    }]}};
  }
  return {file,d,archived};
}

test('native posting proof binds only the exact branded detail to one observed employer-scoped application frame',()=>{
  const page=observed(), proof=observedApplicationPosting(page);
  assert.equal(proof.key,'ashby:example:'+id);
  assert.deepEqual(proof.urls,[hash(page.url),hash(address)]);
  for(const changed of [
    {...page,url:'https://careers.example.test/jobs'}, {...page,pendingInteraction:true},
    {...page,url:address+'?ashby_jid='+other}, {...page,documentId:'another-tab:1'},
    {...page,frames:[...page.frames,{...page.frames[1],url:'https://jobs.ashbyhq.com/other/'+id}]},
    {...page,frames:[page.frames[0],{...page.frames[1],embeddingVisibility:{state:'unknown'}}]},
    {...page,frames:[page.frames[0],{...page.frames[1],url:'https://jobs.ashbyhq.com/example/'+other}]},
  ])assert.equal(observedApplicationPosting(changed),null);
  const differentQuery=observed();differentQuery.url=address+'?other=variant';differentQuery.frames[0].url=differentQuery.url;
  assert.deepEqual(observedApplicationPosting(differentQuery).urls,[hash(differentQuery.url)]);
  const run={goal:{applicationHistoryFile:'selected'}};noteApplicationPosting(run,'agent',native(page));
  assert.equal(run.goalApplicationPostingBindings[0].key,proof.key);
  noteApplicationPosting(run,'agent',native(page));assert.equal(run.goalApplicationPostingBindings.length,1);
});

test('a ledger-recorded confirmation stays advisory and never removes work from the dispatch set',async t=>{
  const {file,d,archived}=await fixture(t),runs=[await archived(observed())];
  const work=rows(active('vanity',address,'Complete employer application'),active('direct',ats+'/application'),
    active('greenhouse-1',board,'Complete form and submit'),active('greenhouse-2',board),
    active('status',board,'Check application status'),{key:'fresh',status:'pending',targetUrl:'https://jobs.ashbyhq.com/example/'+other},
    {key:'directory',status:'pending',targetUrl:'https://careers.example.test/jobs'});
  const g={id:binding.goalId,generation:2,workItems:work,applicationHistoryFile:file};
  const history=await applicationQueueHistory({goal:g,binding,runs,taskId,dataDir:d});
  const held=confirmedApplicationItems(work,binding,history);
  assert.deepEqual([...held],['vanity','direct','greenhouse-1','greenhouse-2'],'the ledger still reports its confirmations');
  const current={...binding,confirmedApplicationItems:held},selection=goalWorkSelection(work,current);
  assert.equal(selection.availableCount,7,'a ledger record removes no item from the dispatch set');
  assert.equal(selection.nextItem.key,'vanity','a confirmed requisition stays dispatchable; the agent decides the duplicate');
  assert.deepEqual(selection.priorApplications.map(item=>item.key),['vanity','direct','greenhouse-1','greenhouse-2'],
    'the confirmations stay reportable as advisory prior applications');
  assert.equal(work.find(r=>r.key==='vanity').status,'active');
  const duplicateOnly=goalWorkSelection(work.slice(0,4),current);
  assert.equal(duplicateOnly.decision,'continue-recorded-item');
  assert.equal(duplicateOnly.nextItem.key,'vanity');
  const obstacle={target:work[6].target,lastRunId:'before',lastAt:binding.at,methods:['click'],obstacle:{},stateDigest:'digest'};
  const stale={id:'stale',goalId:binding.goalId,nodeId:binding.nodeId,scope:binding.scope,state:'pending',decision:'continue-recorded-item',
    itemKey:'direct',branch:obstacle,originalTarget:obstacle.target,target:work[1].target,deviations:0};
  const assignment=nextWorkAssignment(work,current,obstacle,stale,{id:'after',goalDispatch:{workAssignmentId:stale.id}},null);
  assert.equal(assignment.id,'stale','the ledger no longer diverts the host away from the confirmed item');
  assert.equal(assignment.itemKey,'direct');
  await writeFile(file,JSON.stringify([{url:ats,state:'uncertain'},{url:board,state:'draft'}]));
  const changed=await applicationQueueHistory({goal:{...g,applicationWorkHistory:history},binding,runs,taskId,dataDir:d});
  assert.equal(confirmedApplicationItems(work,binding,changed).size,0);
  assert.deepEqual(changed.aliases,history.aliases);
});

test('an old archive from another node, goal, tab or document cannot grant a branded posting identity',async t=>{
  const {file,d,archived}=await fixture(t),g={id:binding.goalId,generation:2,workItems:rows(active('branded',address)),applicationHistoryFile:file};
  const run=await archived(observed());
  const wrong=structuredClone(run),rec=wrong.toolContinuity.records[0],text=JSON.parse(rec.text);
  text.observationReceipt='obs-'+randomUUID();rec.text=JSON.stringify(text);rec.resultTextSha256=hash(rec.text);
  rec.sourceChars=rec.retainedChars=rec.text.length;
  const otherNode=structuredClone(run);otherNode.toolContinuity.records[0].nodeId='other';
  const history=await applicationQueueHistory({goal:g,binding,runs:[wrong,otherNode,{...run,goal:{id:'other'}}],taskId,dataDir:d});
  assert.equal(history.aliases.length,0);assert.equal(confirmedApplicationItems(g.workItems,binding,history).size,0);
});

test('bounded legacy archive reads resume older matching candidates on the next dispatch',async t=>{
  const {file,d,archived}=await fixture(t),g={id:binding.goalId,generation:2,workItems:rows(active('branded',address)),applicationHistoryFile:file};
  const runs=[await archived(observed(),'old-valid')];
  for(let i=0;i<12;i++){
    const p=observed(i+2);p.frames[1].elements=[];runs.push(await archived(p,'recent-'+i));
  }
  const before=await applicationQueueHistory({goal:g,binding,runs,taskId,dataDir:d});
  assert.equal(before.confirmed.length,0);assert.equal(before.pendingReferences.length,12);
  const after=await applicationQueueHistory({goal:{...g,applicationWorkHistory:before},binding,runs,taskId,dataDir:d});
  assert.deepEqual(after.confirmed,['ashby:example:'+id]);assert.equal(after.pendingReferences,undefined);
});

test('monitoring and affirmative reapplication directions retain their specified application',()=>{
  for(const value of ['Monitor all applications','Please check the status of the application','Reapply to this posting','Apply again even if previously sent'])assert.equal(retainsApplicationTarget(value),true);
  assert.equal(retainsApplicationTarget('Apply to jobs. Do not reapply.'),false);
});
