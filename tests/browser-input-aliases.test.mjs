import test from 'node:test';
import assert from 'node:assert/strict';
import {tmpdir} from 'node:os';
import {BrowserWorkspace,BROWSER_TOOL,normalizeBrowserFillRequest} from '../lib/browser.mjs';
import {validateBrowserActionArguments} from '../lib/browser-action-contract.mjs';
import {preparePressRequest,keyboardModifiers} from '../lib/browser-key-contract.mjs';
import {DirectExecutionAPI,validDirectArguments} from '../lib/direct-execution-api.mjs';

const identity={browser:'relay',tabId:'one',expectedUrl:'https://example.test/',expectedDocumentId:'one:1'};
const catalog=new DirectExecutionAPI({dataDir:tmpdir(),allowedRoot:tmpdir()}).tools();
const directAction=catalog.find(tool=>tool.name==='blackice_browser_action').inputSchema;
const directRead=catalog.find(tool=>tool.name==='blackice_browser_read').inputSchema;
const aliasCases=[
  [{key:'Control+Enter'},{key:'Enter',modifiers:['Control']}],
  [{key:'Ctrl+Enter'},{key:'Enter',modifiers:['Control']}],
  [{key:'Shift+Enter'},{key:'Enter',modifiers:['Shift']}],
  [{key:'ctrl + shift + TAB'},{key:'Tab',modifiers:['Control','Shift']}],
  [{key:'Cmd+Option+Shift+Home'},{key:'Home',modifiers:['Alt','Meta','Shift']}],
  [{key:'Control+Meta+Alt+Shift+Tab'},{key:'Tab',modifiers:['Alt','Control','Meta','Shift']}],
  [{key:'Enter',modifiers:['Ctrl']},{key:'Enter',modifiers:['Control']}],
  [{key:'PageDown',modifiers:['Option','Command']},{key:'PageDown',modifiers:['Alt','Meta']}],
  [{key:'a',modifiers:['Cmd','Shift']},{key:'a',modifiers:['Meta','Shift']}],
];

test('explicit text snapshot reaches the default workspace request without changing input',async t=>{
  const calls=[],driver={status:()=>({available:true,contained:true,activeTab:'one',tabs:[{tabId:'one',url:identity.expectedUrl,documentId:identity.expectedDocumentId}]}),
    perform:async args=>{calls.push(args);return {tabId:'one',url:identity.expectedUrl,documentId:identity.expectedDocumentId,frames:[{frame:'main',text:'Observed page',elements:[]}]};},close:async()=>{}};
  const browser=new BrowserWorkspace({driver});t.after(()=>browser.close());
  const base={action:'snapshot',browser:'relay',tabId:'one'},explicit={...base,view:'text'};
  const before=structuredClone(explicit);
  assert.equal(validDirectArguments(explicit,BROWSER_TOOL.inputSchema),true);
  assert.equal(validDirectArguments({...explicit,requestId:'text-alias'},directRead),true);
  assert.doesNotThrow(()=>validateBrowserActionArguments(explicit));
  await browser.perform(base,{source:'user'});
  await browser.perform(explicit,{source:'user'});
  assert.deepEqual(calls[1],calls[0]);
  assert.deepEqual(explicit,before);
  for(const input of [{...base,view:'html'},{action:'read',view:'text',tabId:'one'}]){
    assert.equal(validDirectArguments(input,BROWSER_TOOL.inputSchema),false);
    assert.throws(()=>validateBrowserActionArguments(input),{code:'BROWSER_VALIDATION'});
    await assert.rejects(browser.perform(input,{source:'user'}),{code:'BROWSER_VALIDATION'});
  }
  assert.equal(calls.length,2);
});

test('named key chords and modifier aliases have the exact existing native event plan',()=>{
  for(const [alias,canonical] of aliasCases){
    const original=structuredClone(alias);
    assert.deepEqual(preparePressRequest(alias),preparePressRequest(canonical),JSON.stringify(alias));
    assert.deepEqual(alias,original,'preparation must not mutate the supplied request');
    assert.equal(validDirectArguments({action:'press',...identity,...alias,observationMode:'initial'},BROWSER_TOOL.inputSchema),true,JSON.stringify(alias));
    assert.equal(validDirectArguments({action:'press',...identity,...alias,requestId:'key-alias'},directAction),true,JSON.stringify(alias));
  }
  assert.equal(keyboardModifiers(['Ctrl','Option','Cmd','Shift']),15);
});

test('alias normalization shares operation identity with canonical input and is idempotent',()=>{
  for(const [alias,canonical] of aliasCases){
    const a={action:'press',...identity,...alias},b={action:'press',...identity,...canonical};
    const normalized=normalizeBrowserFillRequest(a);
    assert.deepEqual(normalized,normalizeBrowserFillRequest(b),JSON.stringify(alias));
    assert.deepEqual(normalizeBrowserFillRequest(normalized),normalized);
  }
  const existing={action:'press',...identity,key:'?',modifiers:['Shift']};
  assert.deepEqual(normalizeBrowserFillRequest(existing),existing,'printable input retains its explicit spelling');
});

test('unsupported and conflicting aliases are rejected by both schema and native admission',()=>{
  for(const input of [
    {key:'Ctrl+V'},{key:'Control+F1'},{key:'Super+Enter'},{key:'Control+Shift+a'},
    {key:'Ctrl+Control+Enter'},{key:'Cmd+Meta+Enter'},{key:'Shift+Shift+Tab'},
    {key:'Ctrl+Enter',modifiers:['Shift']},{key:'Enter',modifiers:['Ctrl','Control']},
    {key:'Enter',modifiers:['Cmd','Meta']},{key:'Enter',modifiers:['Option','Alt']},
    {key:'Enter',modifiers:['Super']},
  ]){
    const args={action:'press',...identity,...input};
    assert.equal(validDirectArguments({...args,observationMode:'initial'},BROWSER_TOOL.inputSchema),false,JSON.stringify(input));
    assert.equal(validDirectArguments({...args,requestId:'invalid-alias'},directAction),false,JSON.stringify(input));
    assert.throws(()=>validateBrowserActionArguments(args),{code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
    assert.deepEqual(normalizeBrowserFillRequest(args),args,'invalid requests remain available for precise diagnostics');
  }
});
