import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRetrievalToolHandler} from '../lib/retrieval-tools.mjs';
import {preparePressRequest} from '../lib/browser-key-contract.mjs';

const payload=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);

test('bundled skill reads return the body and provenance declared by the packaged manifest',async()=>{
 const invoke=createRetrievalToolHandler({cwd:process.cwd()});
 const library=new URL('../lib/skill-library/',import.meta.url);
 const manifest=JSON.parse(await readFile(new URL('index.json',library),'utf8'));
 const ids=new Set(manifest.entries.map(entry=>entry.id));
 for(const id of ['library-modular-development','library-browser-navigation','library-personal-context','library-project-handoff']){
  assert.ok(ids.has(id),'missing required bundled method: '+id);
 }
 for(const declared of manifest.entries){
  const {id}=declared;
  assert.equal(typeof declared.source?.revision,'string',id);
  assert.ok(declared.source.revision.trim(),'missing packaged revision: '+id);
  const result=await invoke({name:'relay_skills',arguments:{action:'read',id}});
  assert.equal(result.success,true,id);
  const {entry}=payload(result);
  assert.equal(entry.id,id);
  assert.equal(entry.source,'bundled',id);
  assert.equal(entry.provenance.revision,declared.source.revision,id);
  assert.equal(entry.content,await readFile(new URL(declared.bodyFile,library),'utf8'),id);
 }
});

test('browser shortcut example uses the supported key and modifier contract',()=>{
 const selectAll=preparePressRequest({key:'a',modifiers:['Control']});
 assert.equal(selectAll.key,'A');
 assert.equal(selectAll.modifiers,2);
 assert.equal(selectAll.printable,null,'Select All must not insert the letter a');
 const enter=preparePressRequest({key:'Enter'});
 assert.equal(enter.key,'Enter');
 assert.equal(enter.modifiers,0);
 assert.throws(()=>preparePressRequest({key:'Ctrl+V'}),{code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
});
