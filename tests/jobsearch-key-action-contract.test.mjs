import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeBrowserFillRequest, createBrowserToolHandler} from '../lib/browser.mjs';
import {inFlightEffectSignature,effectSignaturesForCall} from '../lib/goal-recovery-policy.mjs';
import {createHash} from 'node:crypto';

test('guarded key-only calls canonicalize to press with identical effect identity and no source mutation', () => {
  const page={browser:'relay',tabId:'observed-tab',expectedUrl:'https://forms.example.test/apply',
    expectedDocumentId:'observed-tab:1',observationReceipt:'obs-fixture',ref:'field',key:'Tab'};
  const absent=Object.freeze({...page});
  const alias=Object.freeze({...page,action:'key'});
  const canonical={...page,action:'press'};
  assert.deepEqual(normalizeBrowserFillRequest(absent),canonical);
  assert.deepEqual(normalizeBrowserFillRequest(alias),canonical);
  assert.equal(inFlightEffectSignature({name:'relay_browser',arguments:absent}),
    inFlightEffectSignature({name:'relay_browser',arguments:canonical}));
  assert.equal(inFlightEffectSignature({name:'relay_browser',arguments:alias}),
    inFlightEffectSignature({name:'relay_browser',arguments:canonical}));
  assert.equal(absent.action,undefined);
  assert.equal(alias.action,'key');
  assert.strictEqual(normalizeBrowserFillRequest(canonical),canonical);
});

test('canonical key press checks legacy unknown-effect signatures without silently permitting replay', () => {
  const canonical={action:'press',browser:'relay',tabId:'tab-one',ref:'field',
    expectedUrl:'https://forms.example.test/apply',expectedDocumentId:'tab-one:1',key:'Enter'};
  const oldKey={...canonical,action:'key'};
  const oldUnnamed={...canonical};delete oldUnnamed.action;
  const oldDigest=variant=>createHash('sha256').update(JSON.stringify(['relay_browser',
    Object.fromEntries(Object.entries(variant).sort(([a],[b])=>a.localeCompare(b)))] )).digest('hex');
  const signatures=effectSignaturesForCall({name:'relay_browser',arguments:canonical});
  assert.equal(signatures[0],inFlightEffectSignature({name:'relay_browser',arguments:canonical}));
  assert.equal(signatures.length,3);
  assert.ok(signatures.includes(oldDigest(oldKey)));
  assert.ok(signatures.includes(oldDigest(oldUnnamed)));
});

test('unguarded or ambiguous key intents remain invalid rather than inferring a tab or action', () => {
  for(const input of [
    {key:'Tab'},
    {action:'key',browser:'relay',tabId:'observed-tab',key:'Tab'},
    {action:'key',browser:'relay',tabId:'observed-tab',expectedUrl:'https://forms.example.test/apply',key:'Tab'},
    {action:'key',browser:'relay',tabId:'observed-tab',expectedDocumentId:'observed-tab:1',key:'Tab'},
    {action:'key',browser:'relay',tabId:'observed-tab',expectedDocumentId:'observed-tab:1',expectedUrl:'https://forms.example.test/apply',key:42},
    {action:'key',browser:'relay',tabId:'observed-tab',expectedDocumentId:'observed-tab:1',expectedUrl:'https://forms.example.test/apply',key:''},
  ])assert.strictEqual(normalizeBrowserFillRequest(input),input);
});

test('key-only agent intent enters the existing guarded native press instead of an unnamed Goal handler failure',async()=>{
  const calls=[],status={available:true,contained:true,activeTab:'tab-one',
    tabs:[{tabId:'tab-one',url:'https://forms.example.test/apply',documentId:'tab-one:1',
      purpose:'task',suspended:false,owner:null}],folders:[],ownerActiveTabs:{}};
  const browser={status:()=>status,async perform(args){
    calls.push(args);
    return {tabId:'tab-one',url:'https://forms.example.test/apply',documentId:'tab-one:1',
      receipt:{pressed:true},frames:[{elements:[]}]};
  }};
  const handler=createBrowserToolHandler({browser,maxCalls:4});
  const request={name:'relay_browser',arguments:{browser:'relay',tabId:'tab-one',ref:'field-one',
    expectedUrl:'https://forms.example.test/apply',expectedDocumentId:'tab-one:1',
    key:'Tab'}};
  const performed=await handler(request);
  assert.equal(performed.success,true,JSON.stringify(performed));
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,'press');
  assert.equal(calls[0].key,'Tab');
  assert.equal(request.arguments.action,undefined);
  const invalid=await handler({name:'relay_browser',arguments:{key:'Tab'}});
  assert.equal(invalid.success,false);
  assert.equal(invalid.code,'BROWSER_VALIDATION');
  assert.equal(invalid.actionDispatched,false);
  assert.equal(calls.length,1);
});

test('operation description preserves opaque classification while dispatch rejects unsupported actions',async()=>{
  let observed=0,dispatched=0;
  const browser={status(){observed++;return {available:true,contained:true,tabs:[],folders:[]};},
    async perform(){dispatched++;throw Error('unsupported action reached dispatch');}};
  const handler=createBrowserToolHandler({browser,maxCalls:4});
  const call={name:'relay_browser',arguments:{action:'evaluate',script:'submit()'}};
  const descriptor=await handler.describeOperation(call);
  assert.equal(descriptor.effect,'opaque');
  assert.equal(observed,0);
  assert.equal(dispatched,0);
  const rejected=await handler(call);
  assert.equal(rejected.code,'BROWSER_VALIDATION');
  assert.equal(rejected.actionDispatched,false);
  assert.equal(dispatched,0);
  for(const arguments_ of [{key:'Tab'},{action:'key',key:'Tab'}])
    await assert.rejects(handler.describeOperation({name:'relay_browser',arguments:arguments_}),
      {code:'BROWSER_VALIDATION',actionDispatched:false,inputDispatched:false});
  assert.equal(observed,0);
});
