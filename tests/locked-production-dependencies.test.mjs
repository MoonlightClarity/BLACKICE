import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {
  stageLockedProductionDependencies,
  restoreLockedProductionDependencies
} from '../scripts/locked-production-dependencies.mjs';
const run=promisify(execFile);
async function fixture(t) {
  const base=await fs.mkdtemp(path.join(tmpdir(),'blackice-locked-prod-reference-'));
  t.after(async()=>fs.rm(base,{recursive:true,force:true}));
  const src=path.join(base,'source'),output=path.join(base,'reference');
  await fs.mkdir(src);
  const pkg={name:'production-reference-fixture',version:'1.0.0',dependencies:{example:'1.0.0'}};
  const lock={name:pkg.name,version:pkg.version,lockfileVersion:3,packages:{
    '':{name:pkg.name,version:pkg.version,dependencies:pkg.dependencies},
    'node_modules/example':{name:'example',version:'1.0.0'}
  }};
  await fs.writeFile(path.join(src,'package.json'),JSON.stringify(pkg,null,2));
  await fs.writeFile(path.join(src,'package-lock.json'),JSON.stringify(lock,null,2));
  await fs.writeFile(path.join(src,'.gitignore'),'node_modules/\n');
  await run('git',['init','--quiet',src]);
  await run('git',['-C',src,'add','package.json','package-lock.json','.gitignore']);
  await run('git',['-C',src,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--quiet','-m','Frozen reference fixture']);
  const commit=(await run('git',['-C',src,'rev-parse','HEAD'])).stdout.trim();
  const dependency=path.join(src,'node_modules/example');
  await fs.mkdir(dependency,{recursive:true});
  await fs.writeFile(path.join(dependency,'index.js'),'export default "original locked package";\n');
  await fs.writeFile(path.join(dependency,'LICENSE'),'Original immutable license bytes\n');
  await fs.writeFile(path.join(dependency,'package.json'),JSON.stringify({name:'example',version:'1.0.0'})+'\n');
  await fs.writeFile(path.join(dependency,'.npmignore'),'internal fixture\n');
  return {base,src,output,commit};
}
async function fresh(source,base,name) {
  const checkout=path.join(base,name);
  await run('git',['clone','--quiet',source,checkout]);
  return checkout;
}
test('a prerequisite job transports exact locked production bytes into an npm-free fresh source checkout',async t=>{
  const f=await fixture(t);
  const staged=await stageLockedProductionDependencies({sourceRoot:f.src,outputDir:f.output,sourceCommit:f.commit});
  assert.equal(staged.files,4);
  const m=JSON.parse(await fs.readFile(path.join(f.output,'manifest.json'),'utf8'));
  assert.equal(m.sourceCommit,f.commit);
  assert.equal(m.files.length,4);
  assert.ok(m.files.some(x=>x.path==='node_modules/example/.npmignore'));
  const dst=await fresh(f.src,f.base,'clean');
  await assert.rejects(fs.stat(path.join(dst,'node_modules')),{code:'ENOENT'});
  const restored=await restoreLockedProductionDependencies({sourceRoot:dst,referenceDir:f.output,sourceCommit:f.commit});
  assert.equal(restored.inventorySha256,staged.inventorySha256);
  assert.equal((await fs.readFile(path.join(dst,'node_modules/example/index.js'))).toString(),'export default "original locked package";\n');
  const status=(await run('git',['-C',dst,'status','--porcelain'])).stdout.trim();
  assert.equal(status,'','Restoration must not mutate tracked source');
  await assert.rejects(restoreLockedProductionDependencies({sourceRoot:dst,referenceDir:f.output,sourceCommit:f.commit}),{code:'PROD_REFERENCE_OVERWRITE'});
});
test('tampered dependency bytes fail before anything is copied into the clean checkout',async t=>{
  const f=await fixture(t);
  await stageLockedProductionDependencies({sourceRoot:f.src,outputDir:f.output,sourceCommit:f.commit});
  await fs.writeFile(path.join(f.output,'node_modules/example/index.js'),'changed bytes');
  const clean=await fresh(f.src,f.base,'clean');
  await assert.rejects(restoreLockedProductionDependencies({sourceRoot:clean,referenceDir:f.output,sourceCommit:f.commit}),{code:'PROD_REFERENCE_BYTES'});
  await assert.rejects(fs.stat(path.join(clean,'node_modules')),{code:'ENOENT'});
});
test('source commit, lock and reference inventory bind each independent job',async t=>{
  const f=await fixture(t);
  await assert.rejects(stageLockedProductionDependencies({sourceRoot:f.src,outputDir:f.output,sourceCommit:'a'.repeat(40)}),{code:'PROD_SOURCE_COMMIT'});
  await stageLockedProductionDependencies({sourceRoot:f.src,outputDir:f.output,sourceCommit:f.commit});
  const clean=await fresh(f.src,f.base,'clean');
  const lockPath=path.join(clean,'package-lock.json');
  const altered=JSON.parse(await fs.readFile(lockPath,'utf8'));
  altered.packages['node_modules/example'].version='1.0.1';
  await fs.writeFile(lockPath,JSON.stringify(altered));
  await assert.rejects(restoreLockedProductionDependencies({sourceRoot:clean,referenceDir:f.output,sourceCommit:f.commit}),{code:'PROD_SOURCE_LOCK_MODIFIED'});
});
test('the installer job downloads verified dependency files but does not invoke npm',async ()=>{
  const root=path.resolve(import.meta.dirname,'..');
  const installer=await fs.readFile(path.join(root,'.github/workflows/verify-windows-release.yml'),'utf8');
  const native=await fs.readFile(path.join(root,'.github/workflows/verify-native-browser.yml'),'utf8');
  assert.match(native,/Stage exact locked production dependency source reference/);
  assert.match(native,/locked-production-dependencies\.mjs stage/);
  assert.match(native,/blackice-locked-production-source/);
  assert.match(native,/include-hidden-files: true/);
  assert.match(installer,/uses: actions\/download-artifact@v4/);
  assert.match(installer,/name: blackice-locked-production-source/);
  assert.match(installer,/locked-production-dependencies\.mjs'\) restore/);
  assert.match(installer,/needs: native_browser/);
  assert.doesNotMatch(installer,/npm (?:ci|run|install)/);
});
