import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

test('real Electron uses one existing BLACKICE Browser workspace for independent conversation-owned Chromium tabs',{
  skip:process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 for isolated Electron validation.',
  timeout:60000,
},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'blackice-original-browser-workspace-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const require=createRequire(import.meta.url);
  const fixture=fileURLToPath(new URL('./fixtures/browser-conversation-chrome.cjs',import.meta.url));
  const child=spawn(require('electron'),[fixture,'--fixture-data='+dir],{
    env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',buffer=>output=(output+buffer.toString()).slice(-13000));
  const timer=setTimeout(()=>child.kill(),30000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}).finally(()=>clearTimeout(timer));
  let report;
  try{report=JSON.parse(await readFile(path.join(dir,'result.json'),'utf8'));}
  catch{assert.fail('Real native fixture did not write a result, exit '+code+': '+output);}
  assert.equal(code,0,report.error||output);
  assert.equal(report.passed,true,report.error||output);
  assert.equal(report.onlyDesktopWindow,true);
  assert.equal(report.browserWindows,1);
  assert.equal(report.sameHostViews,true);
  assert.equal(report.originalWebContentsPreserved,true);
  assert.equal(report.retainedDocumentState,7);
  assert.equal(report.navigationOnly,true);
  assert.equal(report.totalOwnedTabs,2);
  assert.equal(report.firstTab,report.restoredTab);
});
