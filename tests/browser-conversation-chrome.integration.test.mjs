import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

test('real Electron conversation chrome binds separate authenticated native views through scoped IPC',{
  skip:process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 for isolated Electron validation.',
  timeout:60000,
},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'blackice-conversation-chrome-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const fixture=fileURLToPath(new URL('./fixtures/browser-conversation-chrome.cjs',import.meta.url));
  const require=createRequire(import.meta.url);
  const child=spawn(require('electron'),[fixture,'--fixture-data='+dir],{
    env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>output=(output+buf.toString()).slice(-11000));
  const timer=setTimeout(()=>child.kill(),15000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}).finally(()=>clearTimeout(timer));
  let report;try{report=JSON.parse(await readFile(path.join(dir,'result-chrome.json'),'utf8'));}
  catch{assert.fail('Electron chrome fixture did not save a result (exit '+code+'): '+output);}
  assert.equal(code,0,report.error||output);
  assert.equal(report.ok,true,report.error);
  assert.equal(report.attachedCount,3);
  assert.deepEqual(report.tabs.slice(0,2),['job','linkedin']);
  assert.match(report.tabs[2],/^fresh-/);
  assert.deepEqual(report.titles,['Job search','LinkedIn','Fresh test']);
  assert.equal(report.initialAddressFocused,true);
});
