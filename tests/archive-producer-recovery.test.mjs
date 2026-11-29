import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {TaskExternalContextStore} from '../lib/task-external-context.mjs';

const typo='a542bcb8-78ea-f40f-c6af-6e7cf2b1b0e2';
const text=value=>({type:'inputText',text:value});
const lookup=args=>({name:'relay_context_page',arguments:args});
async function fixture(t){
  const dataDir=await mkdtemp(path.join(os.tmpdir(),'archive-producer-'));
  t.after(()=>rm(dataDir,{recursive:true,force:true}));
  return new TaskExternalContextStore({dataDir,taskId:'producer-scope',thresholdBytes:10});
}
test('seven mistyped searches preserve the failures and suggest exact successful producers',async t=>{
  const store=await fixture(t);
  const producer = async (name,body) => JSON.parse((await store.archiveResult({name,arguments:{action:'read'}},
    {success:true,contentItems:[text(body)]})).contentItems[0].text).reference;
  const workspace=await producer('relay_workspace','workspace text '.repeat(30));
  const browser=await producer('relay_browser','browser text '.repeat(30));
  const failures=new Set();
  for(let i=0;i<7;i++){
    const call=lookup({action:'search',reference:typo,needle:'Target '+i});
    const failed=await store.handle(call);
    assert.equal(failed.code,'CONTEXT_ARCHIVE_NOT_FOUND');
    assert.equal(failed.contextDiagnostic.archiveReference,typo);
    const guidance=failed.contentItems[0].text;
    assert(guidance.includes(JSON.stringify([{tool:'relay_browser',reference:browser},{tool:'relay_workspace',reference:workspace}])));
    for(const reference of failures)assert(!guidance.includes(reference));
    failed.contentItems.push(text('host receipt '+i));
    const retained=await store.archiveResult(call,failed);
    failures.add(retained.failureArchive.reference);
  }
  assert.equal(failures.size,7);
  assert.equal((await store.handle(lookup({action:'read'}))).success,false);
  assert.equal((await store.handle(lookup({action:'search',reference:browser,needle:'browser text'}))).success,true);
  const list=await store.list();
  for(const reference of failures){
    assert(list.items.some(row=>row.reference===reference));
    assert.equal((await store.handle(lookup({action:'read',reference}))).success,true);
  }
  const reopened=new TaskExternalContextStore({dataDir:path.dirname(path.dirname(store.root)),taskId:store.taskId});
  const error=await reopened.handle(lookup({action:'search',reference:typo,needle:'target'}));
  assert(!error.contentItems[0].text.includes(browser));
});
test('an archived lookup failure alone is never implicitly read or offered as content',async t=>{
  const store=await fixture(t),call=lookup({action:'search',reference:typo,needle:'target'});
  const retained=await store.archiveResult(call,await store.handle(call));
  const error=await store.handle(lookup({action:'read'}));
  assert.equal(error.success,false);
  assert(!error.contentItems[0].text.includes(retained.failureArchive.reference));
  assert.equal((await store.handle(lookup({action:'read',reference:retained.failureArchive.reference}))).success,true);
});
