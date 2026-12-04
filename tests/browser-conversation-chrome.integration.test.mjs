import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

test('real Electron keeps two interactive conversation browser panes inside one BLACKICE desktop window',{
  skip:process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 for isolated Electron validation.',
  timeout:60000,
},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'blackice-embedded-browser-panes-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const require=createRequire(import.meta.url);
  const fixture=fileURLToPath(new URL('./fixtures/browser-conversation-chrome.cjs',import.meta.url));
  const child=spawn(require('electron'),[fixture,'--fixture-data='+dir],{
    env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';
  for(const stream of [child.stdout,child.stderr])
    stream.on('data',buf=>output=(output+buf.toString()).slice(-16000));
  const timer=setTimeout(()=>child.kill(),45000);
  const code=await new Promise((resolve,reject)=>{
    child.once('error',reject);child.once('exit',resolve);
  }).finally(()=>clearTimeout(timer));
  let report;
  try{report=JSON.parse(await readFile(path.join(dir,'result.json'),'utf8'))}
  catch{assert.fail('In-app native fixture did not save its report (exit '+code+'): '+output)}
  assert.equal(code,0,report.error||output);
  assert.equal(report.passed,true,report.error||output);
  const recorded=new Map(report.checks.map(row=>[row.name,row]));
  assert.equal(recorded.get('chat-header-to-inapp-pane')?.actualDOMClick,true);
  assert.equal(recorded.get('chat-header-to-inapp-pane')?.desktopWindows,1);
  assert.equal(recorded.get('first-pane')?.onlyOSWindow,true);
  assert.equal(recorded.get('second-chat-selected-from-app')?.actualChatSelection,true);
  assert.equal(recorded.get('second-chat-selected-from-app')?.secondPaneCreated,true);
  assert.equal(recorded.get('second-chat-selected-from-app')?.osWindows,1);
  assert.equal(recorded.get('two-panes-one-window')?.osWindows,1);
  assert.equal(recorded.get('two-panes-one-window')?.viewRects?.length,2);
  assert.equal(recorded.get('actual-page-mouse-and-keyboard')?.trusted,true);
  assert.equal(recorded.get('actual-page-mouse-and-keyboard')?.typed,true);
  assert.equal(recorded.get('tab-switch-without-detaching')?.aTabs,2);
  assert.equal(recorded.get('tab-switch-without-detaching')?.bTabs,1);
  assert.equal(recorded.get('hidden-pane-agent-continuity')?.bStillVisible,true);
  assert.equal(recorded.get('final')?.osWindows,1);
  assert.equal(recorded.get('final')?.embeddedPanes,2);
});
