import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

test('real Electron adopts an existing headless Chromium page once into the native BLACKICE host without losing its document',{
  skip:process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 for isolated real Electron QA.',
  timeout:60000,
},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'blackice-headless-native-adoption-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:120}));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const require=createRequire(import.meta.url);
  const fixture=fileURLToPath(new URL('./fixtures/browser-headless-native-adoption.cjs',import.meta.url));
  const child=spawn(require('electron'),[fixture,'--fixture-data='+dir],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';
  for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>output=(output+buf.toString()).slice(-15000));
  const timer=setTimeout(()=>child.kill(),45000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}).finally(()=>clearTimeout(timer));
  let report;
  try{report=JSON.parse(await readFile(path.join(dir,'result.json'),'utf8'))}
  catch{assert.fail('Headless native fixture never reported success, exit '+code+' '+output)}
  assert.equal(code,0,report.error||output);
  assert.equal(report.passed,true,report.error||output);
  const checks=new Map(report.checks.map(check=>[check.name,check]));
  assert.equal(checks.get('preexisting-headless-chromium-state')?.count,7);
  assert.equal(checks.get('one-time-adoption-preserves-live-document')?.count,7);
  assert.equal(checks.get('one-time-adoption-preserves-live-document')?.osWindows,1);
  assert.equal(checks.get('stable-host-after-hide-and-reopen')?.sameWebContents,true);
  assert.equal(checks.get('stable-host-after-hide-and-reopen')?.foreignHostDenied,true);
});
