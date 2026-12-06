import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRetrievalToolHandler} from '../lib/retrieval-tools.mjs';
import {preparePressRequest} from '../lib/browser-key-contract.mjs';

const payload=result=>JSON.parse(result.contentItems.find(item=>item.type==='inputText').text);

test('updated tool methods are delivered from their current effective packaged documents',async()=>{
 const invoke=createRetrievalToolHandler({cwd:process.cwd()});
 for(const name of ['modular-development','browser-navigation','personal-context','project-handoff']){
  const entry=payload(await invoke({name:'relay_skills',arguments:{action:'read',id:'library-'+name}})).entry;
  const body=await readFile(new URL('../lib/skill-library/'+name+'.md',import.meta.url),'utf8');
  assert.equal(entry.content,body,name);
  const expectedRevision = name === 'browser-navigation' ? 'recording-action-review-20261206' : 'overnight-tool-guidance-20261130';
  assert.equal(entry.provenance.revision,expectedRevision,name);
  assert.equal(entry.source,'bundled',name);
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
