import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHarnessServer} from '../server.mjs';
import {mountRuntime,runtimeSkillsFixture,selectRuntimeSkill,waitFor,deferred} from './fixture-runtime-skills.mjs';

class NoModelRuntime extends EventEmitter{
 status(){return {connected:true,authenticated:true,models:[]};}
 async start(){return this.status();}
 async close(){}
 async runAgent(){throw Error('Category management must not start a model.');}
}

async function nativeFixture(t){
 const root=await mkdtemp(path.join(tmpdir(),'runtime-category-management-'));
 let app,base,cookie;const calls=[];
 t.after(async()=>{await app?.close();await rm(root,{recursive:true,force:true,maxRetries:10,retryDelay:100});});
 const open=async()=>{
  app=await createHarnessServer({runtime:new NoModelRuntime(),dataDir:root,defaultCwd:root,port:0,remoteAccess:false});
  base=await app.listen();cookie=(await fetch(base)).headers.get('set-cookie').split(';')[0];
 };
 await open();
 const api=async(route,method='GET',payload)=>{
  calls.push({route,method,payload});
  const response=await fetch(new URL(route,base),{method,headers:{Cookie:cookie,'Content-Type':'application/json'},...(method==='GET'?{}:{body:JSON.stringify(payload)})});
  const result=await response.json();
  if(!response.ok)throw Object.assign(Error(result.error?.message||result.error||'Request failed'),{status:response.status});
  return result;
 };
 const f=mountRuntime(t,api);
 await waitFor(()=>f.$('#runtime-status').textContent.includes('runtime sources loaded'),'native Runtime sources');
 return {...f,api,calls,state:()=>api('/api/runtime/organization'),async restart(){f.ui.leave();await app.close();await open();}};
}

async function choose(f,id,value){
 const select=f.$(id);assert.ok(select,'Visible category selector exists: '+id);
 select.value=value;await select.dispatch('change');
}
async function createCategory(f,name,parent='runtime:skill'){
 await f.click('#runtime-new-category');
 await choose(f,'#runtime-category-parent-select',parent);
 await f.input('#runtime-category-name',name);
 await f.$('#runtime-category-form').dispatch('submit');
 await waitFor(()=>f.$('#runtime-category-form').hidden,'category saved through top-level controls');
 const state=await (f.state?.()??f.folders.read());
 return state.folders.find(row=>row.name===name.trim()).id;
}

test('top-level Runtime categories use native HTTP and preserve occupied contents across deletion and restart',async t=>{
 const f=await nativeFixture(t),button=f.$('#runtime-new-category'),management=f.$('#runtime-categories');
 assert.ok(button,'Runtime has a named New category action without opening a source-tree branch');
 assert.equal(button.textContent,'New category');
 assert.equal(button.closest('aside'),null);
 assert.ok(management,'Runtime has a top-level category management disclosure');
 assert.equal(management.querySelector('summary').textContent,'Manage categories');
 assert.equal(management.closest('aside'),null);
 assert.match(f.$('#runtime-category-delete-help').textContent,/items and child categories.*parent.*kept/);
 assert.equal(f.$('#runtime-category-delete').textContent,'Delete category');
 assert.equal(f.$('#runtime-category-delete').disabled,true);

 await f.click(button);
 assert.equal(management.open,true);
 assert.equal(f.$('#runtime-category-form').hidden,false);
 assert.equal(f.$('#runtime-category-parent-select').value,'runtime:skill');
 assert.equal(f.document.activeElement,f.$('#runtime-category-name'));
 await f.click('#runtime-category-cancel');
 const parent=await createCategory(f,'Career'),child=await createCategory(f,'Research',parent);
 assert.ok(f.$('#runtime-category-select').children.some(option=>option.value===child&&option.textContent==='Skills & methods / Career / Research'));
 const before=await f.api('/api/skills/builtin-decomposition');
 await selectRuntimeSkill(f,before);
 const draft=before.content+'\nUnsaved category-management draft.\n';
 await f.input('#runtime-text',draft);
 await choose(f,'#runtime-move-target',parent);
 await f.click('#runtime-move');
 await waitFor(async()=> (await f.state()).assignments[before.id]===parent,'occupied category assignment');
 await choose(f,'#runtime-category-select',parent);
 await f.click('#runtime-category-delete');
 await waitFor(async()=> !(await f.state()).folders.some(row=>row.id===parent),'custom category removed');
 const after=await f.state();
 assert.equal(after.folders.find(row=>row.id===child).parentId,null,'child category relocates to the removed category parent');
 assert.equal(after.assignments[before.id],null,'skill relocates without deletion');
 assert.equal(f.$('#runtime-text').value,draft,'unsaved instruction draft survives organization changes');
 assert.deepEqual(await f.api('/api/skills/'+before.id),before,'the complete saved skill and revision are unchanged');
 assert.equal(f.$('#runtime-category-select').value,'');
 assert.equal(f.$('#runtime-category-delete').disabled,true);
 assert.deepEqual(after.removedCategories,[],'new custom management never removes shipped categories');
 const remove=f.calls.find(call=>call.method==='POST'&&call.payload?.action==='remove');
 assert.deepEqual(remove.payload,{action:'remove',id:parent,relocateContents:true,expectedRevision:after.revision-1});
 await f.restart();
 assert.deepEqual(await f.state(),after,'the native store persists across server restart');
 assert.deepEqual(await f.api('/api/skills/'+before.id),before);
});

test('top-level category creation and deletion admit only one pending organization request',async t=>{
 const f=await runtimeSkillsFixture(t),created=deferred(),deleted=deferred();
 t.after(()=>{created.resolve();deleted.resolve();});
 f.setHook(async call=>{
  if(call.route==='/api/runtime/organization'&&call.method==='POST'&&call.value.action==='create')await created.promise;
 });
 await f.click('#runtime-new-category');
 await f.input('#runtime-category-name','Only once');
 const form=f.$('#runtime-category-form'),first=form.dispatch('submit');
 await waitFor(()=>f.calls.some(call=>call.value?.action==='create'),'pending category creation');
 assert.equal(f.$('#runtime-new-category').disabled,true);
 assert.equal(f.$('#runtime-category-parent-select').disabled,true);
 assert.equal(f.$('#runtime-category-create').disabled,true);
 await form.dispatch('submit');
 assert.equal(f.calls.filter(call=>call.value?.action==='create').length,1);
 created.resolve();await first;
 const saved=await f.folders.read(),id=saved.folders.find(row=>row.name==='Only once').id;
 assert.equal(saved.folders.length,1);
 f.setHook(async call=>{
  if(call.route==='/api/runtime/organization'&&call.method==='POST'&&call.value.action==='remove')await deleted.promise;
 });
 await choose(f,'#runtime-category-select',id);
 const removal=f.click('#runtime-category-delete');
 await waitFor(()=>f.calls.some(call=>call.value?.action==='remove'),'pending category deletion');
 assert.equal(f.$('#runtime-category-select').disabled,true);
 assert.equal(f.$('#runtime-category-delete').disabled,true);
 await f.click('#runtime-category-delete');
 assert.equal(f.calls.filter(call=>call.value?.action==='remove').length,1);
 deleted.resolve();await removal;
 assert.equal((await f.folders.read()).folders.length,0);
});

test('category revision conflicts preserve creation drafts and deletion selection for explicit refresh and retry',async t=>{
 const f=await runtimeSkillsFixture(t),parent=await createCategory(f,'Saved parent');
 await f.click('#runtime-new-category');
 await choose(f,'#runtime-category-parent-select',parent);
 await f.input('#runtime-category-name','Remember this draft');
 let state=await f.folders.read();
 await f.folders.mutate({action:'create',id:'external-category',name:'External category',parentId:null,expectedRevision:state.revision});
 await f.$('#runtime-category-form').dispatch('submit');
 assert.match(f.$('#runtime-organization-status').textContent,/Refresh before another category change/);
 assert.equal(f.$('#runtime-category-form').hidden,false);
 assert.equal(f.$('#runtime-category-name').value,'Remember this draft');
 assert.equal(f.$('#runtime-category-parent-select').value,parent);
 assert.equal(f.$('#runtime-category-create').disabled,true);
 assert.ok(!(await f.folders.read()).folders.some(row=>row.name==='Remember this draft'));
 await f.click('#runtime-refresh');
 await waitFor(()=>!f.$('#runtime-new-category').disabled,'fresh organization revision');
 assert.equal(f.$('#runtime-category-name').value,'Remember this draft');
 assert.equal(f.$('#runtime-category-parent-select').value,parent);
 await f.$('#runtime-category-form').dispatch('submit');
 state=await f.folders.read();
 const child=state.folders.find(row=>row.name==='Remember this draft');
 assert.equal(child.parentId,parent);
 await choose(f,'#runtime-category-select',child.id);
 await f.folders.mutate({action:'update',id:'external-category',name:'External rename',expectedRevision:state.revision});
 await f.click('#runtime-category-delete');
 assert.match(f.$('#runtime-organization-status').textContent,/Refresh before another category change/);
 assert.equal(f.$('#runtime-category-select').value,child.id);
 assert.equal(f.$('#runtime-category-delete').disabled,true);
 assert.ok((await f.folders.read()).folders.some(row=>row.id===child.id),'stale deletion does not remove anything');
 await f.click('#runtime-refresh');
 await waitFor(()=>!f.$('#runtime-category-delete').disabled,'refreshed deletion selection');
 assert.equal(f.$('#runtime-category-select').value,child.id);
 await f.click('#runtime-category-delete');
 assert.ok(!(await f.folders.read()).folders.some(row=>row.id===child.id));
 assert.ok((await f.folders.read()).folders.some(row=>row.id===parent));
});

test('custom category management excludes built-ins and retains invalid or duplicate creation drafts',async t=>{
 const f=await runtimeSkillsFixture(t),id=await createCategory(f,'Career');
 const options=f.$('#runtime-category-select').children.map(option=>option.value);
 assert.deepEqual(options,['',id]);
 const before=await f.folders.read(),posts=()=>f.calls.filter(call=>call.route==='/api/runtime/organization'&&call.method==='POST').length;
 const count=posts();
 for(const value of ['runtime:skill','category:General methods','category:Other skills']){
  await choose(f,'#runtime-category-select',value);
  assert.equal(f.$('#runtime-category-delete').disabled,true);
  await f.click('#runtime-category-delete');
 }
 assert.equal(posts(),count,'a non-custom selection cannot call the delete API');
 assert.deepEqual(await f.folders.read(),before);
 await f.click('#runtime-new-category');
 await f.input('#runtime-category-name','   ');
 await f.$('#runtime-category-form').dispatch('submit');
 assert.equal(posts(),count,'blank names are not submitted');
 await f.input('#runtime-category-name',' career ');
 await f.$('#runtime-category-form').dispatch('submit');
 assert.match(f.$('#runtime-organization-status').textContent,/Duplicate folder name/);
 assert.equal(f.$('#runtime-category-name').value,' career ','server rejection preserves the exact editable draft');
 assert.equal(f.$('#runtime-category-parent-select').value,'runtime:skill');
 assert.equal(f.$('#runtime-category-form').hidden,false);
 assert.deepEqual(await f.folders.read(),before,'rejected duplicate does not change organization');
});
