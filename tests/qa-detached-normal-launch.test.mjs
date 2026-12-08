import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {promises as fs} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {launchDetachedNormal} from '../lib/qa-detached-normal-launch.mjs';

const check=(pid)=>{try{process.kill(pid,0);return true;}catch{return false;}};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(fn,maxMs=8500){
 const start=Date.now();
 while(Date.now()-start<maxMs){const value=await fn();if(value)return value;await pause(90);}
 throw Error('Timeout observing required process state');
}

test('normal launch uses a detached child group, ignored inherited streams and unref',async()=>{
 let once=null,unrefs=0;
 const child=await launchDetachedNormal('C:\\App\\BLACKICE.exe',{
  spawnImpl:(exe,args,opts)=>{
   once={exe,args,opts};
   const callbacks=new Map();
   const mock={
    pid:123,
    once(event,cb){callbacks.set(event,cb);if(event==='spawn')queueMicrotask(cb);return this;},
    unref(){unrefs++}
   };
   return mock;
  }
 });
 assert.equal(child.detached,true);
 assert.equal(child.pid,123);
 assert.equal(unrefs,1);
 assert.equal(once.exe,'C:\\App\\BLACKICE.exe');
 assert.deepEqual(once.args,['--show-inactive']);
 assert.equal(once.opts.detached,true);
 assert.equal(once.opts.stdio,'ignore');
 assert.equal(once.opts.windowsHide,true);
 assert.equal(once.opts.shell,false);
 assert.equal(once.opts.cwd,'C:\\App');
});

test('normal launch rejects untrusted paths and arbitrary flags before any spawn',async()=>{
 let count=0;
 const spawnImpl=()=>{count++;throw Error('Should not launch');};
 for(const exe of ['BLACKICE.exe','\\\\remote\\share\\BLACKICE.exe','C:\\Apps\\blackice.bat']){
  await assert.rejects(launchDetachedNormal(exe,{spawnImpl}),{code:'QA_NORMAL_LAUNCH_INVALID'});
 }
 await assert.rejects(launchDetachedNormal('C:\\Apps\\BLACKICE.exe',{spawnImpl,args:['--headless']}),{code:'QA_NORMAL_LAUNCH_INVALID'});
 assert.equal(count,0);
});

test('on Windows, a detached child survives forcibly stopping its QA controller', {skip:process.platform!=='win32',timeout:22000},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-normal-detached-test-'));
 const marker=path.join(root,'controller-child.json');
 const fixture=fileURLToPath(new URL('./fixtures/qa-detached-launch-supervisor.mjs',import.meta.url));
 const controller=spawn(process.execPath,[fixture,marker],{stdio:'ignore',windowsHide:true});
 let detachedChildPid=null;
 t.after(async()=>{
  try{controller.kill();}catch{}
  if(detachedChildPid!==null&&check(detachedChildPid))try{process.kill(detachedChildPid);}catch{}
  await pause(160);
  await fs.rm(root,{recursive:true,force:true}).catch(()=>{});
 });
 await new Promise((resolve,reject)=>{controller.once('spawn',resolve);controller.once('error',reject);});
 const receipt=await eventually(async()=>{
  try{return JSON.parse(await fs.readFile(marker,'utf8'));}catch{return null;}
 });
 detachedChildPid=receipt.pid;
 assert.equal(receipt.supervisorPid,controller.pid);
 assert.equal(check(detachedChildPid),true);
 controller.kill();
 await eventually(()=>!check(controller.pid));
 assert.equal(check(detachedChildPid),true,'the restored process must survive the QA controller going away');
});
