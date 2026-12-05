import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {browserLinkDescription} from '../desktop/browser-link-description.mjs';
import {publicLinkDescription} from '../lib/browser-observed-links.mjs';

function observe(ids, entries, anchorOptions = {}) {
  const root = {
    getElementById:id=>entries.find(entry=>entry.id===id),
    querySelectorAll:selector=>entries.filter(entry=>'#'+entry.id===selector),
  };
  const anchor = {getAttribute:()=>ids,getRootNode:()=>root,matches:()=>false,checkVisibility:()=>true,...anchorOptions};
  const describe = runInNewContext('('+browserLinkDescription+')',{CSS:{escape:value=>value},
    getComputedStyle:node=>({clipPath:'none',clip:'auto',maskImage:'none',...node.style})});
  return describe(anchor,publicLinkDescription);
}
function caption(id, value, overrides = {}) {
  return {
    id,innerText:value,nodeType:1,tagName:'SPAN',tabIndex:-1,childNodes:[{nodeType:3,length:value.length}],
    getRootNode:()=>({}),closest:()=>null,matches:()=>false,hasAttribute:()=>false,
    checkVisibility:()=>true,getBoundingClientRect:()=>({width:120,height:20}),...overrides,
  };
}

test('visible explicit descriptions retain complete same-root IDREF order',()=>{
  const first=caption('a','Harbour measurements.'),second=caption('b','Datum DG-18.');
  assert.equal(observe('b a',[first,second]),'Datum DG-18. Harbour measurements.');
  assert.equal(observe(null,[first,second]),undefined);
  assert.equal(observe('missing',[first,second]),undefined);
  assert.equal(observe('a absent',[first]),undefined);
  assert.equal(observe('a',[first,caption('a','Another item')]),undefined);
});

test('hidden, editable, credential, unbounded and indirectly associated details are omitted',()=>{
  const cases=[
    caption('a','not rendered',{checkVisibility:()=>false}),
    caption('a','excluded ancestor',{matches:()=>true}),
    caption('a','masked ancestor',{parentElement:caption('parent','',{style:{clipPath:'inset(50%)'}})}),
    caption('a','screen reader',{style:{clip:'rect(0px, 0px, 0px, 0px)'}}),
    caption('a','tiny',{getBoundingClientRect:()=>({width:1,height:1})}),
    caption('a','input',{childNodes:[caption('private','value',{tagName:'INPUT'})]}),
    caption('a','hidden descendant',{childNodes:[caption('outer','hidden',{matches:()=>true})]}),
    caption('a','editor',{isContentEditable:true}),
    caption('a','token: synthetic-value'),
    caption('a','https://archive.example/reset?token=synthetic'),
    caption('a','owner@example.invalid'),
    caption('a','x'.repeat(201)),
    caption('a','many descendants',{childNodes:Array.from({length:25},()=>({nodeType:8}))}),
  ];
  for(const entry of cases)assert.equal(observe('a',[entry]),undefined);
  assert.equal(observe('a',[caption('a','Visible')],{checkVisibility:()=>false}),undefined);
  assert.equal(observe('a',[caption('a','Visible')],{matches:()=>true}),undefined);
});
