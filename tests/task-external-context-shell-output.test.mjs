import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore,eligibleExternalContextCall} from '../lib/task-external-context.mjs';
import {toolResultEvent} from '../lib/tool-outcomes.mjs';
import {createHash} from 'node:crypto';
import {createWorkspaceToolHandler} from '../lib/workspace-tools.mjs';
import {readWorkspaceCommandOutcome} from '../lib/workspace-command-outcome.mjs';

async function fixture(t,opts={}){
 const dataDir=await mkdtemp(path.join(tmpdir(),'blackice-shell-context-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 return new TaskExternalContextStore({
  dataDir,taskId:'shell-task',thresholdBytes:500,
  visibleResultBudgetBytes:1500,forcePageBytes:6400,...opts,
 });
}
const call={name:'relay_workspace',arguments:{action:'run',command:'node --test'}};
const body=overrides=>({
 cwd:'C:\\example',command:'node --test',exitCode:0,signal:null,
 stdout:'NODE_START\n'+'A'.repeat(3200)+'\nNODE_DONE_2030',
 stderr:'',truncated:false,timedOut:false,durationMs:25,shell:'powershell',...overrides,
});
const output=data=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(data)}]});
const parse=response=>JSON.parse(response.contentItems[0].text);

test('archives large successful command stdout while retaining exact exit/status metadata and original bytes',async t=>{
 const store=await fixture(t);
 const original=output(body());
 const result=await store.archiveResult(call,original);
 const view=parse(result);
 assert.equal(view.externalContext,true);
 assert.equal(view.exitCode,0);
 assert.equal(view.signal,null);
 assert.equal(view.timedOut,false);
 assert.equal(view.truncated,false);
 assert.equal(view.command,'node --test');
 assert.equal(view.cwd,'C:\\example');
 assert.equal(view.shell,'powershell');
 assert.equal(view.outputIsExcerpt,true);
 assert.match(view.stdout,/ARCHIVED STDOUT EXCERPT/);
 assert.match(view.stdout,/NODE_START/);
 assert.match(view.stdout,/NODE_DONE_2030/);
 assert(!view.stdout.includes('A'.repeat(900)));
 assert.equal(view.originalStdoutBytes,Buffer.byteLength(body().stdout));
 assert.equal((await store.read({reference:view.reference,maxBytes:8192})).text,original.contentItems[0].text);
 assert.equal(original.contentItems[0].text,JSON.stringify(body()),'The host result is unchanged.');
});

test('nonzero exit keeps full diagnostic text visible and a durable copy with exact failure semantics',async t=>{
 const store=await fixture(t);
 const shell=body({stdout:'A'.repeat(4100),stderr:'ERR_START\n'+'x'.repeat(1500)+'\nERR_FINAL',exitCode:1,signal:'SIGTERM',truncated:true,timedOut:true});
 const original=output(shell),before=toolResultEvent(call,original);
 const returned=await store.archiveResult(call,original),view=parse(returned);
 assert.strictEqual(returned.contentItems,original.contentItems);
 assert.equal(returned.success,true,'The legacy outer wrapper is preserved verbatim.');
 assert.deepEqual(view,shell);
 assert.equal(view.exitCode,1);assert.equal(view.truncated,true);
 assert.equal(view.signal,'SIGTERM');assert.equal(view.timedOut,true);
 assert.equal(view.stderr,shell.stderr);
 assert.equal(before.success,false);assert.equal(toolResultEvent(call,returned).success,false);
 assert.equal(toolResultEvent(call,returned).operationKey,before.operationKey);
 assert.equal(returned.failureArchive.status,'retained');
 const exact=await store.read({reference:returned.failureArchive.reference,maxBytes:8192});
 assert.equal(exact.text,original.contentItems[0].text);
 assert.deepEqual(JSON.parse(exact.text),shell);
});

test('adaptive budget retains first shell result inline but archives subsequent output, then de-duplicates it',async t=>{
 const store=await fixture(t,{visibleResultBudgetBytes:10000,forcePageBytes:6400});
 const data=body({stdout:'Q'.repeat(2600)});
 const first=await store.archiveResult(call,output(data));
 const second=await store.archiveResult(call,output(data));
 const third=await store.archiveResult(call,output(data));
 assert(!parse(first).externalContext);
 assert(!parse(second).externalContext);
 assert(!parse(third).externalContext);
 const fourth=await store.archiveResult(call,output(data));
 assert(parse(fourth).externalContext);
 const again=await store.archiveResult(call,output(data));
 assert.equal(parse(again).reference,parse(fourth).reference);
});

test('unknown command-result shape is never represented as a restorable shell outcome',async t=>{
 const store=await fixture(t);
 const malformed=output({exitCode:0,stdout:'X'.repeat(3500)});
 const returned=await store.archiveResult(call,malformed);
 assert.strictEqual(returned,malformed);
 assert(store.exposedBytes>3000);
});

test('a failed archive leaves entire original command result and exit code intact',async t=>{
 const store=await fixture(t);
 const original=output(body());
 store.save=async()=>{throw Error('storage unavailable');};
 const result=await store.archiveResult(call,original);
 assert.strictEqual(result,original);
 assert.equal(store.exposedBytes,Buffer.byteLength(original.contentItems[0].text));
});

test('only the host-owned workspace run tool is permitted for shell-output archival',()=>{
 assert.equal(eligibleExternalContextCall(call),true);
 assert.equal(eligibleExternalContextCall({...call,namespace:'foreign'}),false);
 assert.equal(eligibleExternalContextCall({name:'relay_browser',arguments:{action:'run'}}),false);
 assert.equal(eligibleExternalContextCall({name:'relay_workspace',arguments:{action:'write'}}),false);
});

test('real shell and direct JavaScript command excerpts retain original bytes and bound native close receipts',async t=>{
 const store=await fixture(t),handler=createWorkspaceToolHandler({cwd:process.cwd()});
 const script="process.stdout.write('OUTPUT_BEGIN'+'A'.repeat(12000)+'OUTPUT_END')";
 const quote=value=>process.platform==='win32'?"'"+value.replaceAll("'","''")+"'":"'"+value.replaceAll("'","'\\''")+"'";
 const shell=(process.platform==='win32'?'& ':'')+quote(process.execPath)+' -e '+quote(script);
 const conditions=[{action:'run',command:shell},{action:'run',command:shell+' # '+'padding '.repeat(160)},
   {action:'run_js',script}];
 for(const [index,args] of conditions.entries()){
  const op={name:'relay_workspace',arguments:args,callId:'command-excerpt-'+index};
  const original=await handler(op),initial=readWorkspaceCommandOutcome(op,original);
  assert.equal(original.success,true);
  assert.equal(initial?.status,'exited');
  const annotated={...original,contentItems:[...original.contentItems,{type:'inputText',text:'DIRECTORY HOST RECEIPT example'}]};
  const result=await store.archiveResult(op,annotated),view=parse(result),outcome=toolResultEvent(op,result).commandExecution;
  assert.equal(view.externalContext,true);
  assert.equal(view.action,args.action);
  assert(view.stdout.includes('OUTPUT_BEGIN')&&view.stdout.includes('OUTPUT_END')&&view.stdout.length<1000);
  assert.equal(view.originalStdoutBytes,Buffer.byteLength(parse(original).stdout));
  assert.equal(view.exitCode,0);
  assert.equal(view.signal,null);
  assert.equal(view.archiveCaptureTruncated,false);
  if(args.action==='run')assert.equal(view.command,args.command.slice(0,1000));
  else{assert.equal(view.language,'javascript');assert.equal(view.directScript,true);assert.equal(view.shell,'none');}
  assert.deepEqual(result.contentItems[1],annotated.contentItems[1]);
  assert.equal(outcome?.originalResultTextSha256,initial.resultTextSha256);
  assert.equal(outcome.resultTextSha256,createHash('sha256').update(result.contentItems[0].text).digest('hex'));
  assert.equal(outcome.requestIdentity,initial.requestIdentity);
  assert.equal(outcome.effectOutcome,'not-assessed');
  assert.equal(outcome.status,'exited');
  assert.equal(readWorkspaceCommandOutcome({...op,callId:'other-invocation'},result),null);
  const changed={...result,contentItems:[{type:'inputText',text:JSON.stringify({...view,exitCode:1})}]};
  assert.equal(readWorkspaceCommandOutcome(op,changed),null);
  assert.strictEqual(await store.archiveResult(op,result),result,'A delivery excerpt is not a new native capture');
  let exact='',offset=0;
  while(offset!==null){
   const page=await store.read({reference:view.reference,offset,maxBytes:8192});
   exact+=page.text;
   offset=page.complete?null:page.nextOffset;
  }
  assert.equal(exact,original.contentItems[0].text);
  if(index>0){
   const {commandExecution,...unbound}=annotated;
   assert.strictEqual(await store.archiveResult(op,unbound),unbound,'Inexact command echo or unbound script retains full evidence');
   assert.strictEqual(await store.archiveResult({...op,callId:'another-request'},annotated),annotated);
  }
 }
});

test('direct JavaScript failures retain complete diagnostics and the original native failure receipt',async t=>{
 const store=await fixture(t),handler=createWorkspaceToolHandler({cwd:process.cwd()});
 const op={name:'relay_workspace',callId:'failed-script',arguments:{action:'run_js',script:"process.stderr.write('E'.repeat(12500));process.exitCode=3"}};
 const original=await handler(op),returned=await store.archiveResult(op,original);
 assert.equal(returned.success,false);assert.equal(returned.failureArchive.status,'retained');
 assert.strictEqual(returned.contentItems,original.contentItems);
 assert.deepEqual(readWorkspaceCommandOutcome(op,returned),readWorkspaceCommandOutcome(op,original));
 assert.equal(toolResultEvent(op,returned).commandExecution.exitCode,3);
});
