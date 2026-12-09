import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { nsisInstallArguments,executeWindowsUpgrade } from '../scripts/windows-upgrade-transaction.mjs';
test('NSIS arguments normalize Windows slashes and retain spaces',()=>{
 assert.equal(nsisInstallArguments('C:/Users/Example Name/AppData/Local/Programs/BLACKICE'),'/S /currentuser /D=C:\\Users\\Example Name\\AppData\\Local\\Programs\\BLACKICE');
 assert.throws(()=>nsisInstallArguments('C:UsersuserAppDataLocalProgramsBLACKICE'),{code:'UPGRADE_INVALID_ROOT'});
});
async function fixture(t){
 const home=await fs.mkdtemp(path.join(os.tmpdir(),'blackice-upgrade-transaction-'));
 t.after(()=>fs.rm(home,{recursive:true,force:true}));
 const root=path.join(home,'BLACKICE');
 await fs.mkdir(path.join(root,'resources','app'),{recursive:true});
 await fs.writeFile(path.join(root,'BLACKICE.exe'),'old executable');
 await fs.writeFile(path.join(root,'resources','app','package.json'),'old package');
 const profile=path.join(home,'Relay');await fs.mkdir(profile);await fs.writeFile(path.join(profile,'sentinel'),'untouched');
 let registration={version:'old'},stops=0;
 const opts={installRoot:root,stop:async()=>{stops++;},verifyOld:async p=>{
  assert.equal(await fs.readFile(path.join(p,'BLACKICE.exe'),'utf8'),'old executable');
  assert.equal(await fs.readFile(path.join(p,'resources','app','package.json'),'utf8'),'old package');
  assert.deepEqual(registration,{version:'old'},'The old application verification must observe restored registration.');
 },captureRegistration:async()=>({...registration}),restoreRegistration:async data=>{registration=data;},
 install:async()=>{await fs.rm(root,{recursive:true});await fs.mkdir(root);await fs.writeFile(path.join(root,'BLACKICE.exe'),'new executable');registration={version:'new'};},
 verifyNew:async p=>{assert.equal(await fs.readFile(path.join(p,'resources','app','package.json'),'utf8'),'new package');}};
 return {root,home,profile,opts,registration:()=>registration,stops:()=>stops};
}
test('false installer success restores exact old files and registration without a second installer',async t=>{
 const f=await fixture(t);
 let error;
 try{await executeWindowsUpgrade(f.opts);}catch(e){error=e;}
 assert.equal(error?.code,'ENOENT');
 assert.equal(error.rollback.restored,true);
 assert.equal(f.stops(),2);
 assert.deepEqual(f.registration(),{version:'old'});
 await f.opts.verifyOld(f.root);
 assert.equal(await fs.readFile(path.join(f.profile,'sentinel'),'utf8'),'untouched');
 assert.equal(await fs.readFile(path.join(error.rollback.failedPayload,'BLACKICE.exe'),'utf8'),'new executable');
 const receipt=JSON.parse(await fs.readFile(path.join(error.rollback.directory,'transaction.json'),'utf8'));
 assert.equal(receipt.stage,'rolled-back');
});
test('nonzero installer exit after uninstall restores old app even when the live directory is absent',async t=>{
 const f=await fixture(t);
 f.opts.install=async()=>{await fs.rm(f.root,{recursive:true});throw Object.assign(Error('installer failed'),{code:2});};
 await assert.rejects(executeWindowsUpgrade(f.opts),e=>e.code===2&&e.rollback?.restored===true);
 await f.opts.verifyOld(f.root);
});
test('unsettled installer retains rollback snapshot without racing its live writes',async t=>{
 const f=await fixture(t);
 f.opts.install=async()=>{await fs.rm(f.root,{recursive:true});throw Object.assign(Error('timeout'),{killed:true});};
 await assert.rejects(executeWindowsUpgrade(f.opts),e=>Boolean(e.backupDirectory));
 assert.equal(f.stops(),1);
 const entries=await fs.readdir(f.home);
 const backup=entries.find(n=>n.startsWith('BLACKICE-rollback-'));
 assert.ok(backup);
 assert.equal(JSON.parse(await fs.readFile(path.join(f.home,backup,'transaction.json'),'utf8')).stage,'installer-unsettled');
});
test('verified new payload commits without rollback',async t=>{
 const f=await fixture(t),install=f.opts.install;
 f.opts.install=async()=>{await install();await fs.mkdir(path.join(f.root,'resources','app'),{recursive:true});await fs.writeFile(path.join(f.root,'resources','app','package.json'),'new package');};
 const result=await executeWindowsUpgrade(f.opts);
 assert.equal(result.installed,true);assert.equal(f.stops(),1);
 assert.deepEqual(f.registration(),{version:'new'});
 assert.equal(JSON.parse(await fs.readFile(path.join(result.backupDirectory,'transaction.json'),'utf8')).stage,'committed');
});
