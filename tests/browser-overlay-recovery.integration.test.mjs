import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { compactBrowserObservation, TaskExternalContextStore } from '../lib/task-external-context.mjs';

const receipt='obs-11111111-1111-4111-8111-111111111111';
const parse=result=>JSON.parse(result.contentItems[0].text);
const asResult=page=>({success:true,contentItems:[{type:'inputText',text:JSON.stringify(page)}]});
function observation(){
  return {tabId:'one',documentId:'document-one',url:'https://fixture.example/profile',observationReceipt:receipt,
    frames:[{frame:'main',text:'Background profile content. '.repeat(3000),elements:[
      ...Array.from({length:330},(_,i)=>({ref:'background-'+i,tag:'input',role:'textbox',name:'Background field '+i})),
      {ref:'search',tag:'input',role:'textbox',name:'Search people',focused:true},
      {ref:'choices',tag:'div',role:'listbox',name:'Search suggestions',interactionRegion:'region-1'},
      {ref:'dismiss',tag:'button',role:'button',name:'Close suggestions',interactionRegion:'region-1'},
    ],interactionContext:{scope:'frame-local',focusedRef:'search',regions:[
      {id:'region-1',tag:'div',role:'listbox',name:'Search suggestions',source:'role'},
    ]}}]};
}
function assertCurrentUI(page){
  const frame=page.frames.find(frame=>frame.elements.some(item=>item.ref==='search'));
  assert.ok(frame);
  assert.equal(frame.elements.find(item=>item.ref==='search').focused,true);
  assert.equal(frame.interactionContext.focusedRef,'search');
  assert.ok(frame.elements.some(item=>item.ref==='choices'&&item.role==='listbox'));
  assert.ok(frame.elements.some(item=>item.ref==='dismiss'&&item.interactionRegion==='region-1'));
  assert.equal(frame.interactionContext.scope,'frame-local');
  assert.equal(frame.interactionContext.relationships,undefined,'Projection cannot invent a controller relationship.');
  assert.ok(frame.elements.length<=24);
  assert.equal(page.observationReceipt,receipt);
}
test('bounded control projection retains current focus and a late unassociated listbox before background fields',()=>{
  const page=observation(),before=JSON.stringify(page),projected=compactBrowserObservation(before);
  assertCurrentUI(projected);
  assert.ok(Buffer.byteLength(JSON.stringify(projected),'utf8')<=5200);
  assert.equal(JSON.stringify(page),before,'Projection cannot modify the source observation.');
});
test('compact interaction context retains only declared relationships to delivered current refs',()=>{
  const page=observation();
  page.frames[0].interactionContext.relationships=[
    {controllerRef:'search',attribute:'aria-controls',region:'region-1'},
    {controllerRef:'unobserved',attribute:'aria-owns',region:'region-1'},
    {controllerRef:'search',attribute:'aria-controls',region:'absent-region'},
  ];
  const projected=compactBrowserObservation(JSON.stringify(page));
  assert.deepEqual(projected.frames[0].interactionContext.relationships,[
    {controllerRef:'search',attribute:'aria-controls',region:'region-1'},
  ]);
});
for(const action of ['snapshot','click'])test(action+' archival retains observed current UI and preserves the complete context in the archive',async t=>{
  const dataDir=await fs.mkdtemp(path.join(tmpdir(),'blackice-overlay-context-'));
  t.after(()=>fs.rm(dataDir,{recursive:true,force:true}));
  const store=new TaskExternalContextStore({dataDir,taskId:'overlay-context',thresholdBytes:1000});
  const original=observation();
  const call={name:'relay_browser',arguments:{action,tabId:'one',...(action==='click'?{ref:'open-search'}:{})}};
  const result=parse(await store.archiveResult(call,asResult(original)));
  assert.equal(result.externalContext,true);
  const inline=result.browserObservation||result;
  assertCurrentUI(inline);
  for(const key of ['tabId','url','documentId','observationReceipt'])assert.equal(result[key],original[key]);
  let offset=0,text='',complete=false;
  for(let i=0;i<40;i++){
    const chunk=parse(await store.handle({arguments:{action:'read',reference:result.reference,offset,maxBytes:4096}}));
    text+=chunk.text;offset=chunk.nextOffset;
    if(chunk.complete){complete=true;break;}
  }
  assert.equal(complete,true,'The full native context remains retrievable.');
  assert.deepEqual(JSON.parse(text).frames[0].interactionContext,original.frames[0].interactionContext);
});

for(const mode of ['live','offscreen'])test(mode+' hidden browser observes overlays and recovers with a trusted Escape preserving the page',{
  skip:process.platform!=='win32'&&process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 on non-Windows hosts with native Electron support.',timeout:90000,
},async t=>{
  const directory=await fs.mkdtemp(path.join(tmpdir(),'blackice-overlay-'+mode+'-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
  const environment={...process.env};delete environment.ELECTRON_RUN_AS_NODE;
  const require=createRequire(import.meta.url);
  const fixture=fileURLToPath(new URL('./fixtures/browser-overlay-recovery-live.mjs',import.meta.url));
  const child=spawn(require('electron'),[fixture,'--fixture-data='+directory,'--fixture-mode='+mode],
    {env:environment,windowsHide:true,shell:false,stdio:['ignore','pipe','pipe']});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{output=(output+chunk.toString()).slice(-6000);});
  const timer=setTimeout(()=>child.kill(),85000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);}).finally(()=>clearTimeout(timer));
  const report=JSON.parse(await fs.readFile(path.join(directory,'result.json'),'utf8'));
  t.diagnostic(JSON.stringify({mode,checks:report.checks,observations:report.observations,error:report.error}));
  assert.equal(code,0,report.error||output);
  assert.equal(report.ok,true,report.error);
  assert.equal(report.onlyLoopback,true);
  assert.equal(report.liveProfileAccessed,false);
  for(const check of ['observed-focus-and-unassociated-listbox-retained-in-archive',
    'covered-target-rejects-without-native-input',
    'trusted-escape-preserves-unsaved-state-and-exposes-current-ref',
    'late-portal-survives-control-budget',
    'dense-observed-focus-and-unassociated-listbox-retained-in-archive',
    'dense-covered-target-rejects-without-native-input',
    'dense-trusted-escape-preserves-unsaved-state-and-exposes-current-ref',
    'declared-region-association-and-visible-dismiss-control',
    'native-popover-and-modal-context','dense-native-popover-and-modal-context',
    'closed-popover-discovery-is-bounded-and-reported','deep-focused-shadow-discovery-reports-limit',
    'all-fixture-windows-remain-hidden'])assert.ok(report.checks.includes(check),check);
});
