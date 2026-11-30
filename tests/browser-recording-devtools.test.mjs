import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createBrowserRecordingDevtools} from '../desktop/browser-recording-devtools.mjs';
import {createFrontendDevtools} from '../desktop/frontend-devtools.mjs';
import {frontendDevtoolsTool} from '../lib/frontend-devtools-tool.mjs';

function fixture() {
 const contents={id:31,isDestroyed:()=>false}, tab={id:'tab-one',window:{webContents:contents,isDestroyed:()=>false}};
 const calls=[], driver={tabs:new Map([[tab.id,tab]]),activate(){throw Error('Recording must not navigate or materialize the page.');}};
 let constructed=0, current={status:'idle',recordingId:null};
 const recorder={
   status:()=>current,
   async start(input){calls.push(['start',input]);current={status:'recording',recordingId:'recording-one',tabId:input.tabId,outputPath:input.outputPath};return {...current};},
   async stop(metadata){calls.push(['stop',metadata]);current={...current,status:'completed',artifact:{path:current.outputPath,bytes:10,sha256:'fixture'}};return {...current};},
   async frame(input){calls.push(['frame',input]);return {...input,imageUrl:'data:image/png;base64,iVBORw0KGgo=',width:800,height:600,requestedTimeMs:input.atMs,actualTimeMs:input.atMs};},
   async dispose(){calls.push(['dispose']);},
 };
 const output=path.join(os.tmpdir(),'blackice-recording-adapter-fixture');
 const adapter=createBrowserRecordingDevtools({getDriver:()=>driver,createRecorder:()=>{constructed++;return recorder;},outputDirectory:()=>output,makeId:()=> 'artifact-one'});
 return {adapter,recorder,calls,driver,tab,contents,output,get constructed(){return constructed;}};
}
const args=(operation,rest={})=>({requestId:'record-'+operation,action:'recording',operation,...rest});

test('status is side-effect free; start binds one existing tab and preserves durable receipt IDs',async()=>{
 const f=fixture();
 assert.deepEqual((await f.adapter.execute(args('status'))).recording,{status:'idle',recordingId:null});
 assert.equal(f.constructed,0);
 const result=await f.adapter.execute(args('start',{tabId:'tab-one',durationMs:12000}),{receiptContext:{jobId:'direct-fixture'}});
 assert.equal(result.target,'browser');assert.equal(result.recording.recordingId,'recording-one');
 const input=f.calls[0][1];
 assert.equal(input.webContents,f.contents);assert.equal(input.durationMs,12000);
 assert.equal(input.outputPath,path.join(f.output,'browser-tab-artifact-one.webm'));
 assert.equal(input.metadata.requestId,'record-start');assert.equal(input.metadata.jobId,'direct-fixture');
 assert.ok(Number.isFinite(Date.parse(input.metadata.invokedAt)));
 await assert.rejects(f.adapter.execute(args('start',{tabId:'tab-one'})),{code:'BROWSER_RECORDING_BUSY'});
 assert.equal(f.calls.length,1);
});

test('invalid duration, ambiguous targets, missing tabs and cancelled calls cannot create a recording',async()=>{
 const f=fixture();
 for(const bad of [
  args('start',{tabId:'missing'}),args('start'),args('start',{tabId:'tab-one',durationMs:999}),
  args('start',{tabId:'tab-one',durationMs:300001}),args('start',{tabId:'tab-one',durationMs:1500.5}),
  args('start',{tabId:'tab-one',target:'main'}),args('start',{tabId:'tab-one',outputPath:'arbitrary.webm'}),
  args('other'),args('stop')
 ]) await assert.rejects(f.adapter.execute(bad));
 const control=new AbortController();control.abort();
 await assert.rejects(f.adapter.execute(args('start',{tabId:'tab-one'}),{signal:control.signal}),{code:'ABORT_ERR'});
 assert.equal(f.constructed,0);assert.deepEqual(f.calls,[]);
});

test('stop requires the exact recording ID and keeps start/stop request identity separate',async()=>{
 const f=fixture();await f.adapter.execute(args('start',{tabId:'tab-one'}));
 assert.equal(f.calls[0][1].durationMs,60000);
 for(const wrong of [args('stop'),args('stop',{recordingId:'another-recording'}),args('status',{recordingId:'another-recording'})])
  await assert.rejects(f.adapter.execute(wrong));
 assert.equal(f.calls.length,1);
 const result=await f.adapter.execute(args('stop',{recordingId:'recording-one'}),{receiptContext:{jobId:'stop-job'}});
 assert.equal(result.recording.status,'completed');assert.equal(result.recording.artifact.bytes,10);
 assert.equal(f.calls[1][1].requestId,'record-stop');assert.equal(f.calls[1][1].jobId,'stop-job');
 const snapshot=await f.adapter.execute(args('status',{recordingId:'recording-one'}));
 snapshot.recording.artifact.bytes=0;
 assert.equal(f.adapter.status().artifact.bytes,10);
});

test('concurrent starts cannot replace an in-progress capture and close waits for disposal',async()=>{
 const f=fixture();let startResolve,disposeResolve;
 f.recorder.start=input=>{f.calls.push(['start',input]);return new Promise(resolve=>{startResolve=resolve;});};
 const pending=f.adapter.execute(args('start',{tabId:'tab-one'}));
 await assert.rejects(f.adapter.execute(args('start',{tabId:'tab-one'})),{code:'BROWSER_RECORDING_BUSY'});
 startResolve({status:'recording',recordingId:'recording-one'});await pending;
 f.recorder.dispose=()=>new Promise(resolve=>{disposeResolve=resolve;});
 const first=f.adapter.close();assert.equal(f.adapter.close(),first);
 let settled=false;first.then(()=>{settled=true;});await Promise.resolve();assert.equal(settled,false);
 await assert.rejects(f.adapter.execute(args('status')),{code:'BROWSER_RECORDING_CLOSED'});
 disposeResolve();await first;
});

test('failed recording finalization is never reported as a completed stop',async()=>{
 const f=fixture();await f.adapter.execute(args('start',{tabId:'tab-one'}));
 f.recorder.stop=async()=>({status:'failed',recordingId:'recording-one',error:'Disk is full'});
 await assert.rejects(f.adapter.execute(args('stop',{recordingId:'recording-one'})),error=>error.code==='BROWSER_RECORDING_FAILED'&&error.data.recording.error==='Disk is full');
});

test('the existing model-callable debug tool routes recording with receipt context and no debugger attachment',async t=>{
 const f=fixture();
 const frontend=createFrontendDevtools({getWindow:()=>null,browserRecording:f.adapter});
 t.after(()=>frontend.close());t.after(()=>f.adapter.close());
 const tool=frontendDevtoolsTool({frontend});
 assert.ok(tool.definition.inputSchema.properties.action.enum.includes('recording'));
 assert.equal(tool.definition.inputSchema.properties.durationMs.maximum,300000);
 const result=await tool.execute(args('start',{tabId:'tab-one'}),{jobId:'durable-start-job'});
 assert.equal(result.success,true);
 const receipt=JSON.parse(result.contentItems[0].text);
 assert.equal(receipt.recording.status,'recording');
 assert.equal(f.calls[0][1].metadata.jobId,'durable-start-job');
 const stopped=await tool.execute(args('stop',{recordingId:receipt.recording.recordingId}),{jobId:'durable-stop-job'});
 assert.equal(stopped.success,true);assert.equal(f.calls[1][1].jobId,'durable-stop-job');
});

test('a model can inspect a saved clip after restart without creating a capture or touching a tab',async t=>{
 const f=fixture();
 const frontend=createFrontendDevtools({getWindow:()=>null,browserRecording:f.adapter});
 t.after(()=>frontend.close());t.after(()=>f.adapter.close());
 const tool=frontendDevtoolsTool({frontend});
 const file=path.join(f.output,'saved.webm');
 const response=await tool.execute(args('frame',{path:file,atMs:1250}),{jobId:'frame-job'});
 assert.equal(response.success,true);
 const receipt=JSON.parse(response.contentItems[0].text);
 assert.equal(receipt.frame.requestedTimeMs,1250);assert.equal(receipt.frame.actualTimeMs,1250);
 assert.equal(response.contentItems[1].type,'inputImage');
 assert.deepEqual(f.calls,[['frame',{filePath:file,atMs:1250}]]);
 assert.equal(f.adapter.status().status,'idle');
 for(const invalid of [args('frame',{path:'relative.webm'}),args('frame',{path:file,atMs:-1}),args('frame',{path:file,atMs:300001}),args('frame',{path:file,tabId:'tab-one'})])
   await assert.rejects(f.adapter.execute(invalid));
 assert.equal(f.calls.length,1);
});
