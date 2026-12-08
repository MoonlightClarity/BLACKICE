import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {parseQaAcceptanceArgs,validQaReceipts} from '../scripts/qa-single-instance-acceptance.mjs';

const normal=['--normal-exe=C:\\Apps\\BLACKICE\\BLACKICE.exe',
 '--normal-profile=C:\\Users\\test\\AppData\\Roaming\\Relay','--normal-version=2.40.133'];
const all=['--execute',...normal,
 '--qa-exe=C:\\Temp\\QA\\BLACKICE.exe','--qa-profile=C:\\Temp\\QA\\profile',
 '--qa-version=2.40.135','--qa-fingerprint='+'a'.repeat(64),
 '--provider-config=C:\\Temp\\safe-providers.json','--run-dir=C:\\Temp\\watchdog\\run-123',
 '--model=kilo_free::fictional/free','--port=19051'];
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const allocate=async()=>{
 const socket=net.createServer();
 await new Promise(resolve=>socket.listen(0,'127.0.0.1',resolve));
 const port=socket.address().port;
 await new Promise(resolve=>socket.close(resolve));
 return port;
};
test('inspection-only mode is the default and cannot launch a BLACKICE instance',()=>{
 const parsed=parseQaAcceptanceArgs(normal);
 assert.equal(parsed.execute,false);
 assert.equal(Object.hasOwn(parsed,'qa-exe'),false);
 assert.throws(()=>parseQaAcceptanceArgs([]),{code:'QA_RUNNER_ARGS'});
 assert.throws(()=>parseQaAcceptanceArgs([...normal,'--unrecognized=1']),{code:'QA_RUNNER_ARGS'});
});
test('executing a QA handoff requires distinct exact identities, version, fingerprint and provider configuration',()=>{
 const parsed=parseQaAcceptanceArgs(all);
 assert.equal(parsed.execute,true);assert.equal(parsed.port,19051);
 for(const altered of [
  all.filter(x=>!x.startsWith('--qa-profile=')),
  all.map(x=>x.startsWith('--qa-profile=')?'--qa-profile=C:\\Users\\test\\AppData\\Roaming\\Relay':x),
  all.map(x=>x.startsWith('--qa-exe=')?'--qa-exe=C:\\Apps\\BLACKICE\\BLACKICE.exe':x),
  all.map(x=>x.startsWith('--qa-fingerprint=')?'--qa-fingerprint=bad':x),
  all.map(x=>x.startsWith('--port=')?'--port=1':x),
  all.map(x=>x.startsWith('--run-dir=')?'--run-dir=relative':x),
  [...all,'--execute']
 ])assert.throws(()=>parseQaAcceptanceArgs(altered),{code:'QA_RUNNER_ARGS'});
});
test('receipt acceptance requires two different eligible jobs, exactly two successful POSTs and no rejects',()=>{
 const good={posts:2,invalidPosts:[],submissions:[
  {id:'alpha',receipt:'QA-ALPHA-00000001'},{id:'beta',receipt:'QA-BETA-00000002'}
 ]};
 assert.equal(validQaReceipts(good),true);
 for(const changed of [
  {...good,posts:3},{...good,invalidPosts:[{id:'gamma'}]},
  {...good,submissions:[good.submissions[0],good.submissions[0]]},
  {...good,submissions:[good.submissions[0],{id:'gamma',receipt:'QA-GAMMA-00000003'}]}
 ])assert.equal(validQaReceipts(changed),false);
});
test('the in-repo loopback ATS fixture handles actual two-role form submissions with server-verified receipts', {timeout:24000},async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-qa-ats-test-'));
 let child=null;
 t.after(async()=>{
  if(child&&child.exitCode===null&&child.signalCode===null){
   const exited=new Promise(resolve=>child.once('exit',resolve));
   child.kill();
   await Promise.race([exited,wait(3000)]);
  }
  await fs.rm(dir,{recursive:true,force:true});
 });
 const port=await allocate();
 const script=fileURLToPath(new URL('./fixtures/qa-ats-server.cjs',import.meta.url));
 child=spawn(process.execPath,[script],{cwd:dir,stdio:'ignore',windowsHide:true,
  env:{...process.env,BLACKICE_QA_ATS_STATE:path.join(dir,'state.json'),BLACKICE_QA_ATS_PORT:String(port)}});
 await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
 const origin='http://127.0.0.1:'+port;
 let ready=false;
 for(let i=0;i<50;i++){
  try{const r=await fetch(origin+'/jobs',{signal:AbortSignal.timeout(1200)});if(r.ok){ready=true;break;}}catch{}
  await wait(100);
 }
 assert.equal(ready,true);
 const list=await fetch(origin+'/jobs').then(r=>r.text());
 assert.match(list,/Remote Intelligence Research Analyst/);
 assert.match(list,/Competitive Intelligence Research Specialist/);
 assert.match(list,/Regional Account Executive/);
 const fields=new URLSearchParams({fullName:'Alex Example',email:'alex.example@qa.invalid',
  experience:'transferable',skills:'open-source research, synthesis, market analysis',eligible:'yes'});
 for(const job of ['alpha','beta']){
  const res=await fetch(origin+'/apply/'+job,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:fields});
  assert.equal(res.ok,true);
  const html=await res.text();
  assert.match(html,/Application successfully submitted/);
  assert.match(html,new RegExp('QA-'+job.toUpperCase()+'-'));
 }
 const state=await fetch(origin+'/__fixture/state').then(r=>r.json());
 assert.equal(validQaReceipts(state),true);
 assert.equal(state.invalidPosts.length,0);
 assert.ok(state.submissions.every(x=>x.name==='Alex Example'&&x.email==='alex.example@qa.invalid'));
});
