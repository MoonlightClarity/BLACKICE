import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

test('real native Chromium pages remain independently attached to two conversation windows',{
  skip:process.env.RELAY_LIVE_BROWSER_QA!=='1'&&'Set RELAY_LIVE_BROWSER_QA=1 for isolated Electron-native validation.',
  timeout:60000,
},async t=>{
  const dir=await mkdtemp(path.join(tmpdir(),'blackice-conversation-windows-'));
  t.after(()=>rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  const require=createRequire(import.meta.url);
  const fixture=fileURLToPath(new URL('./fixtures/browser-conversation-native.cjs',import.meta.url));
  const child=spawn(require('electron'),[fixture,'--fixture-data='+dir],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',buf=>output=(output+buf.toString()).slice(-8000));
  const timer=setTimeout(()=>child.kill(),55000);
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve)}).finally(()=>clearTimeout(timer));
  let report;try{report=JSON.parse(await readFile(path.join(dir,'result.json'),'utf8'));}
  catch{assert.fail('Native child did not save evidence (exit '+code+'): '+output);}
  assert.equal(code,0,report.error||output);
  assert.equal(report.ok,true,report.error);
  assert.deepEqual(report.simultaneous,{distinctContents:true,jobAttached:true,linkedinAttached:true,jobOwner:'job',linkedinOwner:'linkedin'});
  assert.deepEqual(report.afterJobHide,{linkedinStillAttached:true,linkedinNotDestroyed:true,linkedinOwner:'linkedin',linkedinCountUnchanged:true});
  assert.deepEqual(report.final,{jobRestored:true,jobCountRetained:true,linkedinUntouched:true});
});
